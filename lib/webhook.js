// Minimal HTTP server (built-in `http` module only) implementing the two
// endpoints Meta's WhatsApp Cloud API needs:
//   GET  /webhook  -> verification handshake (Meta calls this once when you
//                     register the webhook URL in the Meta App dashboard)
//   POST /webhook  -> incoming events (a parent tapping "Done" / "Not yet")

const http = require("http");
const url = require("url");
const db = require("./db");
const config = require("./config");
const wa = require("./whatsapp");
const reports = require("./reports");
const scheduler = require("./scheduler");
const stt = require("./stt");

// Simple keyword matching for a parent replying in words instead of tapping
// a button (e.g. "haan kha liya"). Deliberately basic and honest about its
// limits — see README "Known limitations". Anything unmatched is logged as
// "unrecognized_text" so nothing silently disappears; it still shows up in
// reports as a gap worth a human follow-up.
//
// IMPORTANT: single-word keywords are matched as WHOLE WORDS only (not
// substrings) — an earlier version matched "ha" inside "hai" ("is", one of
// the most common Hindi words) and misread unrelated sentences as "done".
// Caught by test_freetext_and_report.js before this ever went live.
const DONE_SINGLE_WORDS = ["done", "yes", "haan", "kiya", "achha", "theek"];
const DONE_PHRASES = ["kar liya", "ho gaya", "le liya"];
const NOT_YET_SINGLE_WORDS = ["nahi", "nahin", "no"];
const NOT_YET_PHRASES = ["not yet", "baad mein", "bhool gaya", "bhul gaya"];

function matchFreeText(text) {
  const lower = text.toLowerCase();
  const words = lower.split(/[^a-z]+/).filter(Boolean);

  const isNotYet = NOT_YET_SINGLE_WORDS.some((w) => words.includes(w)) || NOT_YET_PHRASES.some((p) => lower.includes(p));
  const isDone = DONE_SINGLE_WORDS.some((w) => words.includes(w)) || DONE_PHRASES.some((p) => lower.includes(p));

  if (isNotYet) return "not_yet"; // check "not yet" first — more urgent to catch
  if (isDone) return "done";
  return null;
}

function normalizePhone(phone) {
  return phone.replace(/\D/g, "").slice(-10);
}

// --- Auto-registration from the homepage's "Send details on WhatsApp" step ---
//
// Closes a real gap: previously, a family would pay on the homepage, tap
// "Send details on WhatsApp" (which sends a fixed-format message to this
// business number — see kinglet_homepage.html's submitDetails()), and then
// a HUMAN had to read that message and manually run onboarding.js. There was
// no automatic "payment received -> parent registered" pipeline at all.
//
// This doesn't require a Razorpay webhook or a shared backend — it just
// recognizes the exact message format the homepage already sends and
// registers the parent directly, the moment the message arrives.
//
// HONEST LIMITATION: this trusts that whoever sends this exact message has
// actually paid — it does not verify payment. The homepage flow requires
// completing the Razorpay payment step before the "Send details" button is
// reachable, so in normal use payment always happens first, but a family
// (or anyone) could in principle message this exact format directly without
// ever paying. Closing that gap for real needs a Razorpay webhook cross-
// check against a payment record, which needs a real backend + Razorpay Key
// Secret — out of scope for this static-homepage architecture today. Worth
// fixing before this scales past a small manual-trust pilot.
const SETUP_REQUEST_MARKER = "new kinglet setup request";

function parseSetupRequest(text) {
  if (!text || !text.toLowerCase().includes(SETUP_REQUEST_MARKER)) return null;

  const grab = (label) => {
    const re = new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ":\\s*(.+)", "i");
    const m = text.match(re);
    return m ? m[1].trim() : null;
  };

  const parentName = grab("Parent name");
  const parentPhone = grab("Parent WhatsApp");
  const familyName = grab("Family contact name");
  const familyRelation = grab("Family relation");
  const familyPhone = grab("Family WhatsApp");
  const languageRaw = grab("Preferred language");

  // Required fields — if any are missing, this isn't a usable registration;
  // let it fall through to the "unknown number" log instead of half-creating
  // a broken parent record.
  if (!parentName || !parentPhone || !familyName || !familyPhone) return null;

  return {
    parentName,
    parentPhone,
    familyName,
    familyPhone,
    familyRelation: familyRelation || "family member",
    language: (languageRaw || "hindi").toLowerCase(),
  };
}

function findParentByParentPhone(from) {
  return db.getParents().find((p) => normalizePhone(p.parentPhone) === normalizePhone(from));
}

function findParentByFamilyPhone(from) {
  return db.getParents().find((p) => (p.familyContacts || []).some((f) => normalizePhone(f.phone) === normalizePhone(from)));
}

// Shared by both typed replies and transcribed voice replies: matches the
// text against done/not-yet keywords and attaches it to the earliest
// pending check-in. Anything unmatched (or a voice note that couldn't be
// transcribed at all) is logged so it's visible in reports, never silently
// dropped.
function handleFreeText(parent, text, source = "text") {
  const matchedStatus = matchFreeText(text);
  const pending = scheduler.findEarliestPendingItem(parent);
  const unrecognizedStatus = source === "voice" ? "unrecognized_voice" : "unrecognized_text";

  if (matchedStatus && pending) {
    db.logEvent(parent.id, pending.item, matchedStatus, { source });
    console.log(`[webhook] ${source} reply "${text}" from ${parent.parentName} matched as "${matchedStatus}" for "${pending.item}"`);
  } else if (matchedStatus && !pending) {
    console.log(`[webhook] ${source} reply "${text}" matched as "${matchedStatus}" but no pending check-in was found to attach it to — ignoring`);
  } else {
    db.logEvent(parent.id, unrecognizedStatus, unrecognizedStatus, { text, source });
    console.log(`[webhook] ${source} reply from ${parent.parentName}: "${text}" — not recognized as done/not-yet. Logged as "${unrecognizedStatus}" for manual review.`);
  }
}

function handleVerification(req, res, query) {
  const mode = query["hub.mode"];
  const token = query["hub.verify_token"];
  const challenge = query["hub.challenge"];

  if (mode === "subscribe" && token === config.VERIFY_TOKEN) {
    console.log("[webhook] verification succeeded");
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(challenge);
  } else {
    console.log("[webhook] verification failed");
    res.writeHead(403);
    res.end();
  }
}

// Figures out which pending check-in item this reply belongs to.
// Meta sends button replies with the button id we set in whatsapp.js
// (e.g. "food_morning_done" / "food_morning_notyet").
function parseButtonReply(buttonId) {
  if (buttonId.endsWith("_done")) return { item: buttonId.replace(/_done$/, ""), status: "done" };
  if (buttonId.endsWith("_notyet")) return { item: buttonId.replace(/_notyet$/, ""), status: "not_yet" };
  return null;
}

function extractIncomingMessages(body) {
  // Meta's payload shape: entry[].changes[].value.messages[]
  const messages = [];
  try {
    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        for (const msg of change.value.messages || []) {
          messages.push(msg);
        }
      }
    }
  } catch (err) {
    console.error("[webhook] error parsing payload:", err.message);
  }
  return messages;
}

async function handleIncomingMessages(body) {
  const messages = extractIncomingMessages(body);
  for (const msg of messages) {
    const from = msg.from; // phone number, no "+"
    const parentAsUser = findParentByParentPhone(from);
    const parentViaFamily = findParentByFamilyPhone(from);

    if (!parentAsUser && !parentViaFamily) {
      if (msg.type === "text") {
        const setup = parseSetupRequest(msg.text?.body || "");
        if (setup) {
          const existing = db.getParents().find((p) => normalizePhone(p.parentPhone) === normalizePhone(setup.parentPhone));
          if (existing) {
            console.log(`[webhook] setup request for already-registered parent ${setup.parentPhone} from ${from} — ignoring duplicate`);
            await wa.sendPlainText(from, "Looks like this parent is already set up with Kinglet! Message us directly if something looks wrong.");
          } else {
            const parent = db.addParent(setup);
            console.log(`[webhook] auto-registered new parent "${parent.parentName}" (${parent.parentPhone}) from WhatsApp setup request sent by ${from}`);
            await wa.sendPlainText(
              from,
              `Thanks! Kinglet is now set up for ${parent.parentName}. Daily check-ins start tomorrow, and you'll get an alert here if one is missed, plus a weekly summary.`
            );
          }
          continue;
        }
      }
      console.log(`[webhook] message from unknown number ${from}, ignoring`);
      continue;
    }

    // --- Message from the FAMILY contact's number (#2) ---
    if (parentViaFamily && !parentAsUser) {
      // Any message from this number re-opens their 24h WhatsApp session —
      // record it so the scheduler knows a normal (non-template) send is
      // safe again for a while.
      db.touchInbound(parentViaFamily.id, "family");
      if (msg.type === "text" && (msg.text?.body || "").trim().toLowerCase() === "report") {
        const text = reports.weeklyReport(parentViaFamily);
        await wa.sendPlainText(from, text);
        console.log(`[webhook] on-demand report sent to family contact ${from} for ${parentViaFamily.parentName}`);
      } else {
        console.log(`[webhook] message from family contact ${from} — only "report" is handled today, ignoring other text`);
      }
      continue;
    }

    // --- Message from the PARENT's own number (#1) ---
    const parent = parentAsUser;
    // Same session-tracking as above, for the parent's own number.
    db.touchInbound(parent.id, "parent");

    // Button tap reply
    if (msg.type === "interactive" && msg.interactive?.button_reply) {
      const buttonId = msg.interactive.button_reply.id;

      // A tap on a template-sent check-in (used when the parent's session
      // was closed — see scheduler.js sendCheckin). Template buttons have a
      // single fixed payload configured once in Meta Business Manager, not
      // one per check-in item like our normal sendButtons() ids, so we
      // can't tell which item this is from the button id alone — attribute
      // it to the earliest pending check-in instead, exactly like a
      // free-text or voice reply already does.
      if (buttonId === "GENERIC_DONE" || buttonId === "GENERIC_NOTYET") {
        const status = buttonId === "GENERIC_DONE" ? "done" : "not_yet";
        const pending = scheduler.findEarliestPendingItem(parent);
        if (pending) {
          db.logEvent(parent.id, pending.item, status, { source: "template_button" });
          console.log(`[webhook] ${parent.parentName} replied "${status}" (template button) for "${pending.item}"`);
        } else {
          console.log(`[webhook] ${parent.parentName} tapped a template button but no pending check-in was found — ignoring`);
        }
        continue;
      }

      const parsed = parseButtonReply(buttonId);
      if (parsed) {
        db.logEvent(parent.id, parsed.item, parsed.status);
        console.log(`[webhook] ${parent.parentName} replied "${parsed.status}" for ${parsed.item}`);
      }
      continue;
    }

    // Free text — could be "report" from a parent checking their own
    // status, or a plain-language reply like "haan kha liya" instead of a
    // button tap.
    if (msg.type === "text") {
      const text = (msg.text?.body || "").trim();
      const lower = text.toLowerCase();

      if (lower === "report") {
        await wa.sendPlainText(from, reports.weeklyReport(parent));
        console.log(`[webhook] on-demand report sent to parent ${parent.parentName}`);
        continue;
      }

      handleFreeText(parent, text, "text");
      continue;
    }

    // Voice-note reply — a parent speaking instead of tapping a button or
    // typing. Download the audio, transcribe it, then run it through the
    // exact same matching logic as a typed reply. If transcription isn't
    // configured or fails, this is logged as "unrecognized_voice" rather
    // than silently dropped — before this fix, voice replies were ignored
    // entirely (see task history / README).
    if (msg.type === "audio" && msg.audio?.id) {
      try {
        const audioBuffer = await wa.downloadMedia(msg.audio.id);
        const transcript = await stt.transcribe(audioBuffer, parent.language);
        if (transcript) {
          handleFreeText(parent, transcript, "voice");
        } else {
          db.logEvent(parent.id, "unrecognized_voice", "unrecognized_voice", { source: "voice", reason: "transcription_unavailable" });
          console.log(`[webhook] voice reply from ${parent.parentName} could not be transcribed — logged as "unrecognized_voice" for manual review.`);
        }
      } catch (err) {
        console.error(`[webhook] failed to process voice reply from ${parent.parentName}:`, err.message);
        db.logEvent(parent.id, "unrecognized_voice", "unrecognized_voice", { source: "voice", reason: "download_or_processing_error" });
      }
      continue;
    }
  }
}

function start() {
  const server = http.createServer((req, res) => {
    const parsed = url.parse(req.url, true);

    // Plain health check for hosting platforms (Render/Railway) — always
    // 200, no Meta verification params needed. Meta's own webhook handshake
    // still goes through GET /webhook below, unchanged.
    if (parsed.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("OK");
      return;
    }

    if (parsed.pathname !== "/webhook") {
      res.writeHead(404);
      res.end();
      return;
    }

    if (req.method === "GET") {
      handleVerification(req, res, parsed.query);
      return;
    }

    if (req.method === "POST") {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        // Ack Meta immediately (it expects a fast 200), process in the
        // background — same pattern any production webhook uses.
        res.writeHead(200);
        res.end("EVENT_RECEIVED");
        try {
          const body = JSON.parse(raw || "{}");
          handleIncomingMessages(body).catch((err) => console.error("[webhook] error handling message:", err.message));
        } catch (err) {
          console.error("[webhook] bad payload:", err.message);
        }
      });
      return;
    }

    res.writeHead(405);
    res.end();
  });

  server.listen(config.PORT, () => {
    console.log(`[webhook] listening on port ${config.PORT} (path: /webhook)`);
  });

  return server;
}

module.exports = { start, handleIncomingMessages, parseButtonReply, parseSetupRequest };
