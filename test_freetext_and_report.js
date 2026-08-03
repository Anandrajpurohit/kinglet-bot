// Second test scenario — covers what test_scenario.js doesn't:
//   1. Family contact texts "report" -> gets the report sent to THEM
//      (this was a real bug: family numbers were never matched before)
//   2. Parent replies in free text ("haan kha liya") instead of tapping a
//      button -> correctly attributed to the right pending check-in
//   3. Parent sends nonsense text -> logged as unrecognized, not lost
//
// Safe: MOCK_MODE, throwaway data file, no real messages sent.
//
// Run with: node test_freetext_and_report.js

const path = require("path");
const fs = require("fs");

process.env.MOCK_MODE = "true";
const TEST_DATA_FILE = path.join(__dirname, "data", "test_freetext.json");
fs.writeFileSync(TEST_DATA_FILE, JSON.stringify({ parents: [] }, null, 2));
process.env.KINGLET_DATA_FILE = TEST_DATA_FILE;

const db = require("./lib/db");
const webhook = require("./lib/webhook");

function line(msg) {
  console.log("\n" + "=".repeat(70));
  console.log(msg);
  console.log("=".repeat(70));
}

async function main() {
  const parent = db.addParent({
    parentName: "Test Parent 2",
    parentPhone: "+919111111111",
    familyName: "Test Family 2",
    familyPhone: "+919222222222",
    familyRelation: "daughter",
    language: "hindi",
    checkins: { food_morning: "08:00", walk: "17:00" },
  });
  db.logEvent(parent.id, "food_morning", "sent");

  line('TEST 1 — Family contact (#2) texts "report"');
  await webhook.handleIncomingMessages({
    entry: [{ changes: [{ value: { messages: [{ from: "919222222222", type: "text", text: { body: "report" } }] } }] }],
  });
  console.log(">>> If you see a [MOCK WHATSAPP SEND] -> +919222222222 above, TEST 1 PASSED.");

  line('TEST 2 — Parent (#1) replies free text "haan kha liya" for food_morning');
  await webhook.handleIncomingMessages({
    entry: [{ changes: [{ value: { messages: [{ from: "919111111111", type: "text", text: { body: "haan kha liya" } }] } }] }],
  });
  const afterFreeText = db.getParentById(parent.id);
  const matched = afterFreeText.log.find((e) => e.item === "food_morning" && e.status === "done");
  console.log(matched ? "TEST 2 PASSED — free text correctly matched to food_morning = done." : "TEST 2 FAILED.");

  line("TEST 3 — Parent sends nonsense text, should be logged not lost");
  db.logEvent(parent.id, "walk", "sent");
  await webhook.handleIncomingMessages({
    entry: [{ changes: [{ value: { messages: [{ from: "919111111111", type: "text", text: { body: "kaisa mausam hai aaj" } }] } }] }],
  });
  const afterNonsense = db.getParentById(parent.id);
  const unrecognized = afterNonsense.log.find((e) => e.status === "unrecognized_text" && e.text === "kaisa mausam hai aaj");
  console.log(unrecognized ? "TEST 3 PASSED — nonsense text logged as unrecognized, not lost." : "TEST 3 FAILED.");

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
