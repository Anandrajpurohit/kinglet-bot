// Tests the 24-hour WhatsApp session-window fix.
//
// WhatsApp only allows a normal free-form send (buttons/text) to a number
// that has messaged us within the last 24 hours — a daily check-in bot is
// us messaging FIRST, so this window closes constantly in real use, not
// just as an edge case. Before this fix, sendCheckin/escalate/reports always
// used the free-form send, which Meta would reject once a parent or family
// contact had been quiet for a day. This proves:
//   1. A parent who has never messaged us (or hasn't in >24h) gets the
//      check-in via template, not a plain button send.
//   2. Once they reply, their session re-opens, and the next check-in goes
//      out as a normal button send again.
//   3. A tap on a template's quick-reply button (fixed payload
//      GENERIC_DONE/GENERIC_NOTYET, since templates can't carry a per-item
//      id) is correctly matched to the earliest pending check-in.
//
// Safe: MOCK_MODE, throwaway data file, no real network calls.
//
// Run with: node test_session_window.js

const path = require("path");
const fs = require("fs");

process.env.MOCK_MODE = "true";
const TEST_DATA_FILE = path.join(__dirname, "data", "test_session_window.json");
fs.writeFileSync(TEST_DATA_FILE, JSON.stringify({ parents: [] }, null, 2));
process.env.KINGLET_DATA_FILE = TEST_DATA_FILE;

const db = require("./lib/db");
const wa = require("./lib/whatsapp");
const scheduler = require("./lib/scheduler");
const webhook = require("./lib/webhook");

function line(msg) {
  console.log("\n" + "=".repeat(70));
  console.log(msg);
  console.log("=".repeat(70));
}

async function main() {
  const parent = db.addParent({
    parentName: "Session Window Test Parent",
    parentPhone: "+919777000001",
    familyName: "Session Window Test Family",
    familyPhone: "+919777000002",
    familyRelation: "son",
    language: "english",
    checkins: { food_morning: "08:00" },
  });

  line("TEST 1 — Parent has never messaged us: check-in must go out via TEMPLATE, not a normal button send");
  let usedButtons = false;
  let usedTemplate = false;
  const originalSendButtons = wa.sendButtons;
  const originalSendTemplateCheckin = wa.sendTemplateCheckin;
  wa.sendButtons = async (...args) => { usedButtons = true; return originalSendButtons(...args); };
  wa.sendTemplateCheckin = async (...args) => { usedTemplate = true; return originalSendTemplateCheckin(...args); };

  await scheduler.runCheckinPass(db.getParentById(parent.id), "08:00");

  console.log(usedTemplate && !usedButtons
    ? "PASS — used the template send (session was closed, as expected for a parent who never messaged us)."
    : "FAIL — should have used the template, not a normal button send.");

  line("TEST 2 — Parent replies (any message) — this should re-open their 24h session");
  await webhook.handleIncomingMessages({
    entry: [{ changes: [{ value: { messages: [{ from: "919777000001", type: "text", text: { body: "haan" } }] } }] }],
  });
  const afterReply = db.getParentById(parent.id);
  console.log(afterReply.parentLastInboundAt
    ? "PASS — parentLastInboundAt was recorded after an inbound message."
    : "FAIL — parentLastInboundAt was never set.");
  console.log(scheduler.isSessionOpen(afterReply.parentLastInboundAt)
    ? "PASS — session now correctly reads as open."
    : "FAIL — session should be open right after a reply.");

  line("TEST 3 — Next check-in (different item) should now use the normal button send, session is open");
  usedButtons = false;
  usedTemplate = false;
  db.updateParent(parent.id, (p) => { p.checkins.medication_morning = "09:00"; });
  await scheduler.runCheckinPass(db.getParentById(parent.id), "09:00");
  console.log(usedButtons && !usedTemplate
    ? "PASS — used the normal button send now that the session is open."
    : "FAIL — should have used buttons, not the template.");

  wa.sendButtons = originalSendButtons;
  wa.sendTemplateCheckin = originalSendTemplateCheckin;

  line("TEST 4 — Tapping a template's quick-reply button (fixed payload GENERIC_DONE) matches the earliest pending check-in");
  // Resolve medication_morning (still pending from TEST 3) so food_morning
  // is unambiguously the only — and therefore earliest — pending item below.
  db.logEvent(parent.id, "medication_morning", "done");
  // Force the session closed again so this reads like a real template-era reply.
  db.updateParent(parent.id, (p) => { p.parentLastInboundAt = null; });
  db.logEvent(parent.id, "food_morning", "sent"); // pretend a fresh check-in just went out via template
  await webhook.handleIncomingMessages({
    entry: [{ changes: [{ value: { messages: [{ from: "919777000001", type: "interactive", interactive: { button_reply: { id: "GENERIC_DONE" } } }] } }] }],
  });
  const afterTemplateTap = db.getParentById(parent.id);
  const matched = afterTemplateTap.log.some((e) => e.item === "food_morning" && e.status === "done" && e.source === "template_button");
  console.log(matched
    ? "PASS — template quick-reply tap correctly matched to food_morning = done."
    : "FAIL — template button tap was not matched correctly.");

  line("ALL TESTS COMPLETE");

  try {
    fs.unlinkSync(TEST_DATA_FILE);
  } catch (err) {
    fs.writeFileSync(TEST_DATA_FILE, JSON.stringify({ parents: [] }, null, 2));
  }
}

main().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
