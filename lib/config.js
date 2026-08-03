// Central config — all read from environment variables, with safe defaults
// so the bot runs out of the box in MOCK_MODE without any real credentials.

// Tiny built-in .env loader (no "dotenv" package needed — keeps this
// project at zero npm dependencies). Silently does nothing if no .env file
// exists yet, which is the normal state before you've gone live.
(function loadDotEnv() {
  const fs = require("fs");
  const path = require("path");
  const envPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (process.env[key] === undefined) process.env[key] = value;
  }
})();

const MOCK_MODE = process.env.MOCK_MODE !== "false"; // default true (safe)

module.exports = {
  MOCK_MODE,
  PORT: parseInt(process.env.PORT || "3000", 10),
  WHATSAPP_TOKEN: process.env.WHATSAPP_TOKEN || "",
  PHONE_NUMBER_ID: process.env.PHONE_NUMBER_ID || "",
  // Google Cloud Text-to-Speech API key — leave blank to skip voice notes
  // and fall back to text-only check-ins (bot still works fine without it).
  GOOGLE_TTS_API_KEY: process.env.GOOGLE_TTS_API_KEY || "",
  // Google Cloud Speech-to-Text API key — leave blank and incoming voice
  // replies are logged as "unrecognized_voice" for manual review instead
  // of being transcribed automatically.
  GOOGLE_STT_API_KEY: process.env.GOOGLE_STT_API_KEY || "",
  VERIFY_TOKEN: process.env.VERIFY_TOKEN || "kinglet_verify_me",
  GRAPH_API_VERSION: process.env.GRAPH_API_VERSION || "v20.0",
  // WhatsApp's free-form-message window: once a number has been silent this
  // long, we must switch to a pre-approved message template instead of a
  // normal button/text send, or Meta rejects it. 24 is Meta's actual rule —
  // do not increase this without checking Meta's current policy.
  SESSION_WINDOW_HOURS: parseInt(process.env.SESSION_WINDOW_HOURS || "24", 10),
  // Names of the WhatsApp message templates you create and get approved in
  // Meta Business Manager (WhatsApp Manager > Message Templates) before
  // going live. Each check-in template needs exactly one body variable
  // (the check-in question text) and two quick-reply buttons with FIXED
  // payloads "GENERIC_DONE" / "GENERIC_NOTYET" — see README for the exact
  // template text to submit. The alert template is for escalations/reports
  // sent to the family contact when their session is also closed; same
  // one-body-variable shape, no buttons needed.
  WHATSAPP_TEMPLATE_CHECKIN_HINDI: process.env.WHATSAPP_TEMPLATE_CHECKIN_HINDI || "kinglet_checkin_hi",
  WHATSAPP_TEMPLATE_CHECKIN_ENGLISH: process.env.WHATSAPP_TEMPLATE_CHECKIN_ENGLISH || "kinglet_checkin_en",
  WHATSAPP_TEMPLATE_ALERT: process.env.WHATSAPP_TEMPLATE_ALERT || "kinglet_alert_en",
  // How long to wait for a reply before escalating to the family contact
  SILENCE_ESCALATION_MINUTES: parseInt(process.env.SILENCE_ESCALATION_MINUTES || "180", 10), // 3 hours
  // How often the scheduler loop checks the clock (in ms)
  LOOP_INTERVAL_MS: parseInt(process.env.LOOP_INTERVAL_MS || "60000", 10), // 1 minute
  // Day/time weekly report goes out (0 = Sunday)
  WEEKLY_REPORT_DAY: 0,
  WEEKLY_REPORT_TIME: "18:00",
  MONTHLY_REPORT_TIME: "18:00",
};
