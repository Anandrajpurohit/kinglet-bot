// Thin wrapper around Meta's WhatsApp Cloud API. Uses Node's built-in
// https module only — no dependency install required.
//
// In MOCK_MODE (the default), nothing is actually sent — every "send" is
// printed to the console so you can see exactly what the bot would say,
// with zero risk and zero API credentials needed. Flip MOCK_MODE=false
// once you have a real WHATSAPP_TOKEN + PHONE_NUMBER_ID from Meta.

const https = require("https");
const config = require("./config");

function sendPlainText(to, body) {
  return sendMessage(to, { type: "text", text: { body } });
}

// Sends a message with two quick-reply buttons, e.g. "Done" / "Not yet".
// IMPORTANT: this is a free-form "session" message — WhatsApp only allows it
// to a number that has messaged us within the last 24 hours. Outside that
// window Meta rejects it. The scheduler checks this before calling here;
// see sendTemplateMessage below for the fallback.
function sendButtons(to, bodyText, buttons) {
  return sendMessage(to, {
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: bodyText },
      action: {
        buttons: buttons.map((b, i) => ({
          type: "reply",
          reply: { id: b.id || `btn_${i}`, title: b.title },
        })),
      },
    },
  });
}

// --- Message templates (for messaging outside the 24-hour session window) ---
// A daily check-in bot is exactly the case Meta built templates for: we're
// messaging someone first, not replying within a live conversation. Once a
// parent (or family contact) hasn't messaged us in over 24 hours, this is
// the only way to reach them — sendButtons()/sendPlainText() would be
// rejected by the API at that point. Templates must be created and approved
// in Meta Business Manager first (see README); this just references them by
// name. Each template here is built with exactly one body variable, so the
// same function works for any of them.
function sendTemplateMessage(to, templateName, languageCode, bodyText) {
  return sendMessage(to, {
    type: "template",
    template: {
      name: templateName,
      language: { code: languageCode },
      components: [{ type: "body", parameters: [{ type: "text", text: bodyText }] }],
    },
  });
}

// Sends a check-in via template (parent's session is closed). The template
// must have two quick-reply buttons configured with FIXED payloads
// "GENERIC_DONE" / "GENERIC_NOTYET" at creation time in Meta Business
// Manager — template buttons can't carry a different payload per check-in
// item the way our normal sendButtons() ids do, so the reply is matched to
// the earliest pending check-in instead (same approach already used for
// free-text and voice replies — see webhook.js).
function sendTemplateCheckin(to, bodyText, lang = "hindi") {
  const templateName = lang === "english" ? config.WHATSAPP_TEMPLATE_CHECKIN_ENGLISH : config.WHATSAPP_TEMPLATE_CHECKIN_HINDI;
  const languageCode = lang === "english" ? "en" : "hi";
  return sendTemplateMessage(to, templateName, languageCode, bodyText);
}

// Sends an escalation alert or report via template (family contact's
// session is closed). Alerts/reports are English-only today regardless of
// parent.language (that's a pre-existing limitation, not new here), so
// this always uses the one English alert template.
function sendTemplateAlert(to, bodyText) {
  return sendTemplateMessage(to, config.WHATSAPP_TEMPLATE_ALERT, "en", bodyText);
}

function sendMessage(to, messagePayload) {
  const payload = {
    messaging_product: "whatsapp",
    to,
    ...messagePayload,
  };

  if (config.MOCK_MODE) {
    console.log("\n[MOCK WHATSAPP SEND] ->", to);
    console.log(JSON.stringify(payload, null, 2));
    return Promise.resolve({ mock: true });
  }

  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const options = {
      hostname: "graph.facebook.com",
      path: `/${config.GRAPH_API_VERSION}/${config.PHONE_NUMBER_ID}/messages`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        Authorization: `Bearer ${config.WHATSAPP_TOKEN}`,
      },
    };
    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(JSON.parse(data || "{}"));
        } else {
          reject(new Error(`WhatsApp API error ${res.statusCode}: ${data}`));
        }
      });
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

// --- Voice note support ---
// Meta requires a two-step flow for audio: upload the file to get a
// media_id, then send a message referencing that media_id. Implemented
// with a hand-built multipart/form-data body so this stays a zero-dependency
// project (no "form-data" npm package needed).
//
// HONEST NOTE: like the TTS module, this network call has not been verified
// against the real Graph API from within the build sandbox (outbound
// network there is restricted to package registries — see lib/tts.js for
// detail). The request is built to match Meta's documented multipart upload
// contract; test it for real once deployed, before trusting it with a real
// family.
function uploadMedia(buffer, mimeType = "audio/mpeg", filename = "checkin.mp3") {
  if (config.MOCK_MODE) {
    console.log(`[MOCK WHATSAPP] would upload ${buffer.length}-byte ${mimeType} file "${filename}"`);
    return Promise.resolve({ id: "mock_media_" + Date.now() });
  }

  const boundary = "----kingletBoundary" + Date.now();
  const parts = [];
  parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="messaging_product"\r\n\r\nwhatsapp\r\n`);
  parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="type"\r\n\r\n${mimeType}\r\n`);
  parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`);
  const head = Buffer.from(parts.join(""), "utf8");
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const body = Buffer.concat([head, buffer, tail]);

  return new Promise((resolve, reject) => {
    const options = {
      hostname: "graph.facebook.com",
      path: `/${config.GRAPH_API_VERSION}/${config.PHONE_NUMBER_ID}/media`,
      method: "POST",
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": body.length,
        Authorization: `Bearer ${config.WHATSAPP_TOKEN}`,
      },
    };
    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(JSON.parse(data));
        else reject(new Error(`Media upload error ${res.statusCode}: ${data}`));
      });
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

// High-level helper: upload the audio buffer, then send it as a voice note.
// Returns true on (apparent) success, false if it failed for any reason —
// callers should treat false as "fall back to text", never throw.
async function sendVoiceNote(to, audioBuffer) {
  try {
    const media = await uploadMedia(audioBuffer, "audio/mpeg", "checkin.mp3");
    await sendMessage(to, { type: "audio", audio: { id: media.id } });
    return true;
  } catch (err) {
    console.error(`[whatsapp] voice note send failed for ${to}, falling back to text:`, err.message);
    return false;
  }
}

// --- Downloading incoming voice notes ---
// Meta's flow for reading a received voice message: 1) GET the media's
// metadata (returns a temporary download URL) using the media id from the
// webhook payload, 2) GET that URL (also needs the bearer token) to fetch
// the actual audio bytes.
//
// HONEST NOTE: same caveat as uploadMedia above — untested against the
// real Graph API from within the build sandbox.
function downloadMedia(mediaId) {
  if (config.MOCK_MODE) {
    console.log(`[MOCK WHATSAPP] would download media id "${mediaId}"`);
    return Promise.resolve(Buffer.from("MOCK_AUDIO_BYTES"));
  }

  return new Promise((resolve, reject) => {
    const metaOptions = {
      hostname: "graph.facebook.com",
      path: `/${config.GRAPH_API_VERSION}/${mediaId}`,
      method: "GET",
      headers: { Authorization: `Bearer ${config.WHATSAPP_TOKEN}` },
    };
    const metaReq = https.request(metaOptions, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`Media metadata fetch error ${res.statusCode}: ${data}`));
          return;
        }
        const meta = JSON.parse(data);
        const fileUrl = new URL(meta.url);
        const fileOptions = {
          hostname: fileUrl.hostname,
          path: fileUrl.pathname + fileUrl.search,
          method: "GET",
          headers: { Authorization: `Bearer ${config.WHATSAPP_TOKEN}` },
        };
        const fileReq = https.request(fileOptions, (fileRes) => {
          const chunks = [];
          fileRes.on("data", (chunk) => chunks.push(chunk));
          fileRes.on("end", () => {
            if (fileRes.statusCode >= 200 && fileRes.statusCode < 300) resolve(Buffer.concat(chunks));
            else reject(new Error(`Media download error ${fileRes.statusCode}`));
          });
        });
        fileReq.on("error", reject);
        fileReq.end();
      });
    });
    metaReq.on("error", reject);
    metaReq.end();
  });
}

module.exports = {
  sendPlainText,
  sendButtons,
  sendMessage,
  uploadMedia,
  sendVoiceNote,
  downloadMedia,
  sendTemplateMessage,
  sendTemplateCheckin,
  sendTemplateAlert,
};
