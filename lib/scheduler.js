// The core "looping method" scheduler: a simple setInterval loop that wakes
// up every LOOP_INTERVAL_MS (default: every minute), checks the clock
// against each parent's check-in times, and:
//   1. sends a check-in message when its time hits
//   2. escalates to the family contact if there's been no reply after
//      SILENCE_ESCALATION_MINUTES
//   3. sends the weekly / monthly report to the family contact on schedule
//
// This is intentionally a plain loop (not a cron library) so the whole
// project runs with zero npm installs.

const db = require("./db");
const wa = require("./whatsapp");
const config = require("./config");
const reports = require("./reports");
const tts = require("./tts");

const CHECKIN_COPY = {
  food_morning: { hindi: "Namaste! Kya aapne khana kha liya?", english: "Hi! Have you had your food?" },
  medication_morning: { hindi: "Kya aapne aaj ki dawai le li?", english: "Have you taken today's medicine?" },
  water: { hindi: "Paani peene ka time ho gaya — piya kya?", english: "Time for some water — have you had enough today?" },
  walk: { hindi: "Thodi der ki walk ho gayi aaj?", english: "Did you manage a short walk today?" },
  vitals: { hindi: "Kya aapne aaj BP/sugar check kiya?", english: "Have you checked your BP/sugar today?" },
  wellbeing: { hindi: "Aaj aap kaise mehsoos kar rahe hain?", english: "How are you feeling today?" },
  evening_family_call: { hindi: "Ghar walo se baat karne ka time — call kar liya?", english: "Time to call family — have you called them yet?" },
};

// WhatsApp only allows a normal button/text send to a number that has
// messaged us within the last SESSION_WINDOW_HOURS (24, per Meta's current
// policy). Outside that window we must use a pre-approved message template
// instead, or the send gets rejected. lastInboundAt is null the very first
// time (before anyone has ever messaged us), which correctly counts as
// "closed" here too.
function isSessionOpen(lastInboundAt) {
  if (!lastInboundAt) return false;
  const hoursSince = (Date.now() - new Date(lastInboundAt).getTime()) / 3600000;
  return hoursSince < config.SESSION_WINDOW_HOURS;
}

function nowHHMM(date = new Date()) {
  const h = String(date.getHours()).padStart(2, "0");
  const m = String(date.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

function isToday(isoString) {
  const d = new Date(isoString);
  const now = new Date();
  return d.toDateString() === now.toDateString();
}

function hasSentToday(parent, item) {
  return parent.log.some((e) => e.item === item && e.status === "sent" && isToday(e.at));
}

function findTodaysSentEvent(parent, item) {
  return [...parent.log].reverse().find((e) => e.item === item && e.status === "sent" && isToday(e.at));
}

function hasRepliedAfter(parent, item, sentAt) {
  return parent.log.some(
    (e) => e.item === item && (e.status === "done" || e.status === "not_yet") && new Date(e.at) > new Date(sentAt)
  );
}

function hasEscalatedAfter(parent, item, sentAt) {
  return parent.log.some((e) => e.item === item && e.status === "escalated" && new Date(e.at) > new Date(sentAt));
}

// Finds the earliest check-in sent today that's still awaiting a reply.
// Used by the webhook to figure out which check-in a free-text reply
// (e.g. "haan kha liya" instead of a button tap) should be attributed to.
function findEarliestPendingItem(parent) {
  const pending = [];
  for (const item of Object.keys(parent.checkins)) {
    const sentEvent = findTodaysSentEvent(parent, item);
    if (!sentEvent) continue;
    if (hasRepliedAfter(parent, item, sentEvent.at)) continue;
    pending.push({ item, sentEvent });
  }
  pending.sort((a, b) => new Date(a.sentEvent.at) - new Date(b.sentEvent.at));
  return pending[0] || null;
}

async function sendCheckin(parent, item) {
  const lang = (parent.language || "hindi").toLowerCase().includes("eng") ? "english" : "hindi";
  const copy = CHECKIN_COPY[item] || { hindi: "Check-in", english: "Check-in" };
  const text = copy[lang];

  // Voice note first (if TTS is available), so the parent hears it spoken
  // in their own language — then the button prompt right after, since
  // WhatsApp doesn't support quick-reply buttons attached to audio
  // messages. If TTS generation fails or isn't configured, this simply
  // degrades to text+buttons only — never blocks the check-in from going out.
  const audio = await tts.generateVoiceNote(text, lang);
  if (audio) {
    const sent = await wa.sendVoiceNote(parent.parentPhone, audio);
    if (!sent) console.log(`[scheduler] voice note failed for "${item}" — continuing with text+buttons anyway`);
  }

  // A daily check-in is us messaging first, not replying — so once the
  // parent's session has closed (no message from them in 24h), a normal
  // button send would be rejected by Meta. Fall back to the approved
  // template in that case. See whatsapp.js sendTemplateCheckin for how the
  // reply gets matched back to the right item (template buttons can't carry
  // a per-item payload the way sendButtons' ids do).
  if (isSessionOpen(parent.parentLastInboundAt)) {
    await wa.sendButtons(parent.parentPhone, text, [
      { id: `${item}_done`, title: "✅ Done" },
      { id: `${item}_notyet`, title: "Not yet" },
    ]);
  } else {
    await wa.sendTemplateCheckin(parent.parentPhone, text, lang);
    console.log(`[scheduler] "${item}" sent via template — parent's 24h session was closed`);
  }
  db.logEvent(parent.id, item, "sent");
  console.log(`[scheduler] sent "${item}" check-in to ${parent.parentName} (${parent.parentPhone})`);
}

async function escalate(parent, item, sentEvent) {
  const family = parent.familyContacts[0];
  if (!family || !family.phone) return;
  const label = reports.ITEM_LABELS[item] || item;
  const text =
    `Kinglet alert: ${parent.parentName} hasn't responded to today's "${label}" check-in ` +
    `(sent at ${new Date(sentEvent.at).toLocaleTimeString()}). ` +
    `This may just mean the phone is in another room — worth a quick call to check in.`;
  // Same 24h-session rule applies to the family contact — they may not
  // have messaged the bot in a while either, especially early on.
  if (isSessionOpen(parent.familyLastInboundAt)) {
    await wa.sendPlainText(family.phone, text);
  } else {
    await wa.sendTemplateAlert(family.phone, text);
    console.log(`[scheduler] escalation sent via template — family contact's 24h session was closed`);
  }
  db.logEvent(parent.id, item, "escalated");
  console.log(`[scheduler] escalated "${item}" for ${parent.parentName} to family contact ${family.name} (${family.phone})`);
}

async function runCheckinPass(parent, currentTime) {
  for (const [item, time] of Object.entries(parent.checkins)) {
    if (time === currentTime && !hasSentToday(parent, item)) {
      await sendCheckin(parent, item);
    }
  }

  // Escalation pass: look at every check-in sent today with no reply yet
  for (const item of Object.keys(parent.checkins)) {
    const sentEvent = findTodaysSentEvent(parent, item);
    if (!sentEvent) continue;
    if (hasRepliedAfter(parent, item, sentEvent.at)) continue;
    if (hasEscalatedAfter(parent, item, sentEvent.at)) continue;

    const minutesSinceSent = (Date.now() - new Date(sentEvent.at).getTime()) / 60000;
    if (minutesSinceSent >= config.SILENCE_ESCALATION_MINUTES) {
      await escalate(parent, item, sentEvent);
    }
  }
}

function hasSentReportThisWeek(parent) {
  const startOfWeek = new Date();
  startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay()); // back to Sunday
  startOfWeek.setHours(0, 0, 0, 0);
  return parent.log.some((e) => e.item === "weekly_report" && e.status === "sent" && new Date(e.at) >= startOfWeek);
}

function hasSentReportThisMonth(parent) {
  const startOfMonth = new Date();
  startOfMonth.setDate(1);
  startOfMonth.setHours(0, 0, 0, 0);
  return parent.log.some((e) => e.item === "monthly_report" && e.status === "sent" && new Date(e.at) >= startOfMonth);
}

async function sendToFamily(parent, family, text) {
  // Same 24h-session rule as everywhere else: a scheduled report is us
  // messaging first, so it needs the template fallback if the family
  // contact hasn't messaged the bot recently.
  if (isSessionOpen(parent.familyLastInboundAt)) {
    await wa.sendPlainText(family.phone, text);
  } else {
    await wa.sendTemplateAlert(family.phone, text);
    console.log(`[scheduler] report sent via template — family contact's 24h session was closed`);
  }
}

async function runReportPass(parent, now, currentTime) {
  const family = parent.familyContacts[0];
  if (!family || !family.phone) return;

  if (now.getDay() === config.WEEKLY_REPORT_DAY && currentTime === config.WEEKLY_REPORT_TIME && !hasSentReportThisWeek(parent)) {
    await sendToFamily(parent, family, reports.weeklyReport(parent));
    db.logEvent(parent.id, "weekly_report", "sent");
    console.log(`[scheduler] sent weekly report for ${parent.parentName} to ${family.phone}`);
  }

  if (now.getDate() === 1 && currentTime === config.MONTHLY_REPORT_TIME && !hasSentReportThisMonth(parent)) {
    await sendToFamily(parent, family, reports.monthlyReport(parent));
    db.logEvent(parent.id, "monthly_report", "sent");
    console.log(`[scheduler] sent monthly report for ${parent.parentName} to ${family.phone}`);
  }
}

async function tick() {
  const now = new Date();
  const currentTime = nowHHMM(now);
  const parents = db.getParents();
  for (const parent of parents) {
    try {
      await runCheckinPass(parent, currentTime);
      await runReportPass(parent, now, currentTime);
    } catch (err) {
      console.error(`[scheduler] error processing ${parent.parentName}:`, err.message);
    }
  }
}

function start() {
  console.log(`[scheduler] looping every ${config.LOOP_INTERVAL_MS / 1000}s (MOCK_MODE=${config.MOCK_MODE})`);
  tick(); // run once immediately on boot
  return setInterval(tick, config.LOOP_INTERVAL_MS);
}

module.exports = { start, tick, nowHHMM, runCheckinPass, runReportPass, findEarliestPendingItem, isSessionOpen };
