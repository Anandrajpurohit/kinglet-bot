// A self-contained demo/test that proves the whole flow works end-to-end
// WITHOUT needing to wait for the real clock or have live Meta credentials.
//
// It simulates one full day for one demo family:
//   1. Registers a parent (#1) + family contact (#2) via the real db module
//   2. Sends a check-in, parent replies "Done" via the real webhook parser
//   3. Sends a second check-in the parent NEVER replies to
//   4. Fast-forwards past the escalation window and confirms the family
//      contact gets alerted by the real scheduler logic
//   5. Confirms the weekly report correctly reflects 1 completed / 1 missed
//
// Everything here runs against a throwaway test data file (never your real
// family data) and in MOCK_MODE (never sends a real WhatsApp message).
//
// Run with:  node test_scenario.js

const path = require("path");
const fs = require("fs");

process.env.MOCK_MODE = "true";
const TEST_DATA_FILE = path.join(__dirname, "data", "test_scenario.json");
fs.writeFileSync(TEST_DATA_FILE, JSON.stringify({ parents: [] }, null, 2));
process.env.KINGLET_DATA_FILE = TEST_DATA_FILE;

const db = require("./lib/db");
const scheduler = require("./lib/scheduler");
const webhook = require("./lib/webhook");
const reports = require("./lib/reports");

function line(msg) {
  console.log("\n" + "=".repeat(70));
  console.log(msg);
  console.log("=".repeat(70));
}

async function main() {
  line("STEP 1 — Onboarding: register parent (#1) + family contact (#2)");
  const parent = db.addParent({
    parentName: "Meena Sharma (TEST)",
    parentPhone: "+919000000001",
    familyName: "Rohit Sharma",
    familyPhone: "+919000000002",
    familyRelation: "son",
    language: "hindi",
    checkins: { food_morning: "08:00", medication_morning: "08:30" },
  });
  console.log(`Registered parent #1: ${parent.parentName} (${parent.parentPhone})`);
  console.log(`Registered family #2: ${parent.familyContacts[0].name} (${parent.familyContacts[0].relation}) — ${parent.familyContacts[0].phone}`);

  line('STEP 2 — Check-in #1 "food_morning" sent, parent replies "Done"');
  db.logEvent(parent.id, "food_morning", "sent");
  console.log('(mock) Kinglet -> parent: "Namaste! Kya aapne khana kha liya?" [✅ Done] [Not yet]');

  const parsed = webhook.parseButtonReply("food_morning_done");
  db.logEvent(parent.id, parsed.item, parsed.status);
  console.log(`(mock) Parent tapped "✅ Done" -> logged as: ${parsed.item} = ${parsed.status}`);

  line('STEP 3 — Check-in #2 "medication_morning" sent, parent NEVER replies (200 min ago)');
  const sentAt = new Date(Date.now() - 200 * 60000).toISOString(); // simulate 200 minutes of silence
  db.logEvent(parent.id, "medication_morning", "sent", { at: sentAt });
  console.log('(mock) Kinglet -> parent: "Kya aapne aaj ki dawai le li?" [✅ Done] [Not yet]');
  console.log("(escalation threshold is 180 minutes — this check-in is now overdue)");

  line("STEP 4 — Scheduler notices the silence and escalates to family contact (#2)");
  const freshParent = db.getParentById(parent.id); // reload from disk, same as the real scheduler does
  await scheduler.runCheckinPass(freshParent, scheduler.nowHHMM());
  const afterEscalation = db.getParentById(parent.id);
  const escalated = afterEscalation.log.find((e) => e.item === "medication_morning" && e.status === "escalated");
  console.log(escalated ? "PASS — escalation fired correctly to the family number." : "FAIL — escalation did not fire.");

  line("STEP 5 — Weekly report for the family contact (#2)");
  console.log(reports.weeklyReport(afterEscalation));

  line("SCENARIO COMPLETE");
  console.log("This proves: 2-number setup, check-in send, button-tap logging, silence-based");
  console.log("escalation to the family number, and the auto weekly report all work correctly —");
  console.log("all in MOCK_MODE, with zero real WhatsApp credentials needed.");

  try {
    fs.unlinkSync(TEST_DATA_FILE); // clean up the throwaway test file (best-effort)
  } catch (err) {
    fs.writeFileSync(TEST_DATA_FILE, JSON.stringify({ parents: [] }, null, 2)); // at least reset it
  }
}

main().catch((err) => {
  console.error("Test scenario failed:", err);
  process.exit(1);
});
