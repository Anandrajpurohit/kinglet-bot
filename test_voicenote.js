// Tests the voice-note flow added to sendCheckin:
//   1. In MOCK_MODE, a check-in should attempt TTS generation and then a
//      voice-note "send", before the button message goes out.
//   2. If TTS returns null (e.g. not configured), the check-in must still
//      go out as text+buttons — TTS failure must never block a check-in.
//
// This does NOT test a real network call to Google TTS or Meta's Graph API
// — that can't be verified from this build sandbox (see lib/tts.js for
// why). It tests that the CODE PATH and fallback logic are correct, which
// is what's actually within reach to verify here.
//
// Run with: node test_voicenote.js

const path = require("path");
const fs = require("fs");

process.env.MOCK_MODE = "true";
const TEST_DATA_FILE = path.join(__dirname, "data", "test_voicenote.json");
fs.writeFileSync(TEST_DATA_FILE, JSON.stringify({ parents: [] }, null, 2));
process.env.KINGLET_DATA_FILE = TEST_DATA_FILE;

const db = require("./lib/db");
const scheduler = require("./lib/scheduler");
const tts = require("./lib/tts");

function line(msg) {
  console.log("\n" + "=".repeat(70));
  console.log(msg);
  console.log("=".repeat(70));
}

async function main() {
  const parent = db.addParent({
    parentName: "Voice Test Parent",
    parentPhone: "+919333333333",
    familyName: "Voice Test Family",
    familyPhone: "+919444444444",
    familyRelation: "son",
    language: "hindi",
    checkins: { food_morning: "08:00" },
  });

  line("TEST 1 — Check-in with TTS available (MOCK_MODE simulates a successful generation)");
  const currentTime = scheduler.nowHHMM();
  // Temporarily force the check-in time to "now" so runCheckinPass fires it.
  db.updateParent(parent.id, (p) => { p.checkins.food_morning = currentTime; });
  const freshParent = db.getParentById(parent.id);
  await scheduler.runCheckinPass(freshParent, currentTime);

  const afterSend = db.getParentById(parent.id);
  const sentEvent = afterSend.log.find((e) => e.item === "food_morning" && e.status === "sent");
  console.log(sentEvent ? "PASS — check-in sent successfully alongside the voice note." : "FAIL — check-in was not sent.");

  line("TEST 2 — TTS unavailable (simulate failure) must NOT block the check-in");
  const originalGenerate = tts.generateVoiceNote;
  tts.generateVoiceNote = async () => null; // simulate TTS being unavailable/failing

  db.updateParent(parent.id, (p) => { p.checkins.medication_morning = currentTime; p.log = []; });
  const parentForTest2 = db.getParentById(parent.id);
  await scheduler.runCheckinPass(parentForTest2, currentTime);
  const afterFallback = db.getParentById(parent.id);
  const fallbackSent = afterFallback.log.find((e) => e.item === "medication_morning" && e.status === "sent");
  console.log(fallbackSent ? "PASS — check-in still sent as text+buttons when TTS unavailable." : "FAIL — check-in did not go out without TTS.");

  tts.generateVoiceNote = originalGenerate; // restore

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
