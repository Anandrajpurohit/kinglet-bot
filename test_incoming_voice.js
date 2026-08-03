// Tests the incoming voice-note reply handling added to webhook.js.
//
// Before this fix, a parent replying with an actual voice message (as
// opposed to a button tap or typed text) was silently dropped — msg.type
// "audio" wasn't handled at all. This proves it now:
//   1. Downloads the (mock) audio and attempts transcription
//   2. If transcription succeeds, the transcript is matched exactly like a
//      typed reply and attached to the right pending check-in
//   3. If transcription is unavailable (the honest default without a real
//      Google STT key, and always in MOCK_MODE), it's logged as
//      "unrecognized_voice" — visible for manual review, never silently lost
//
// Safe: MOCK_MODE, throwaway data file, no real network calls.
//
// Run with: node test_incoming_voice.js

const path = require("path");
const fs = require("fs");

process.env.MOCK_MODE = "true";
const TEST_DATA_FILE = path.join(__dirname, "data", "test_incoming_voice.json");
fs.writeFileSync(TEST_DATA_FILE, JSON.stringify({ parents: [] }, null, 2));
process.env.KINGLET_DATA_FILE = TEST_DATA_FILE;

const db = require("./lib/db");
const webhook = require("./lib/webhook");
const stt = require("./lib/stt");

function line(msg) {
  console.log("\n" + "=".repeat(70));
  console.log(msg);
  console.log("=".repeat(70));
}

async function main() {
  const parent = db.addParent({
    parentName: "Voice Reply Test Parent",
    parentPhone: "+919555555555",
    familyName: "Voice Reply Test Family",
    familyPhone: "+919666666666",
    familyRelation: "daughter",
    language: "hindi",
    checkins: { food_morning: "08:00" },
  });
  db.logEvent(parent.id, "food_morning", "sent");

  line("TEST 1 — Voice reply with NO transcription available (honest MOCK_MODE default)");
  await webhook.handleIncomingMessages({
    entry: [{ changes: [{ value: { messages: [{ from: "919555555555", type: "audio", audio: { id: "mock_media_abc" } }] } }] }],
  });
  const afterUnrecognized = db.getParentById(parent.id);
  const unrecognized = afterUnrecognized.log.find((e) => e.status === "unrecognized_voice");
  console.log(unrecognized ? "PASS — voice reply that couldn't be transcribed was logged, not silently dropped (the bug that existed before this fix)." : "FAIL — voice reply vanished with no trace.");

  line("TEST 2 — Voice reply WITH a successful transcription (simulating a real Google STT response)");
  const originalTranscribe = stt.transcribe;
  stt.transcribe = async () => "haan kha liya"; // simulate what a real STT call would eventually return

  await webhook.handleIncomingMessages({
    entry: [{ changes: [{ value: { messages: [{ from: "919555555555", type: "audio", audio: { id: "mock_media_def" } }] } }] }],
  });
  const afterTranscribed = db.getParentById(parent.id);
  const matched = afterTranscribed.log.find((e) => e.item === "food_morning" && e.status === "done" && e.source === "voice");
  console.log(matched ? "PASS — transcribed voice reply correctly matched as done for food_morning." : "FAIL — transcribed reply was not matched correctly.");

  stt.transcribe = originalTranscribe;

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
