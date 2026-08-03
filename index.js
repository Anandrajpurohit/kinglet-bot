// Entry point — starts the webhook server (receives replies) and the
// looping scheduler (sends check-ins, escalates, sends reports).
//
//   node index.js
//
// Runs in MOCK_MODE by default (no real WhatsApp messages sent — everything
// is printed to the console instead). See README.md for how to go live.

const config = require("./lib/config");
const webhook = require("./lib/webhook");
const scheduler = require("./lib/scheduler");

console.log("=== Kinglet bot starting ===");
console.log(`Mode: ${config.MOCK_MODE ? "MOCK (safe, no real messages sent)" : "LIVE (real WhatsApp API calls)"}`);

webhook.start();
scheduler.start();

console.log("=== Kinglet bot running — Ctrl+C to stop ===\n");
