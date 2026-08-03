// Tests auto-registration from the homepage's "Send details on WhatsApp"
// message — the fix for a real gap: previously, a family paying on the
// homepage and sending their setup details still required a HUMAN to read
// that WhatsApp message and manually run onboarding.js. There was no
// automatic "payment done -> parent registered" pipeline at all.
//
// This proves:
//   1. A correctly-formatted setup-request message from an unknown number
//      auto-registers a new parent, with all fields parsed correctly.
//   2. A confirmation reply is sent back to the sender.
//   3. Re-sending the same setup request for an already-registered parent
//      does NOT create a duplicate — it's recognized and politely ignored.
//   4. A message that merely resembles the format but is missing required
//      fields does not create a broken half-registered parent — it falls
//      through to the normal "unknown number, ignoring" path.
//
// Safe: MOCK_MODE, throwaway data file, no real network calls.
//
// Run with: node test_auto_registration.js

const path = require("path");
const fs = require("fs");

process.env.MOCK_MODE = "true";
const TEST_DATA_FILE = path.join(__dirname, "data", "test_auto_registration.json");
fs.writeFileSync(TEST_DATA_FILE, JSON.stringify({ parents: [] }, null, 2));
process.env.KINGLET_DATA_FILE = TEST_DATA_FILE;

const db = require("./lib/db");
const wa = require("./lib/whatsapp");
const webhook = require("./lib/webhook");

function line(msg) {
  console.log("\n" + "=".repeat(70));
  console.log(msg);
  console.log("=".repeat(70));
}

function setupMessage({ parentName, parentPhone, familyName, familyRelation, familyPhone, language }) {
  // Exact format sent by kinglet_homepage.html's submitDetails() /
  // sendDetailsToWhatsApp() — must stay in sync with that file.
  return (
    `New Kinglet setup request:\n\n` +
    `Parent name: ${parentName}\n` +
    `Parent WhatsApp: ${parentPhone}\n` +
    `Family contact name: ${familyName}\n` +
    `Family relation: ${familyRelation}\n` +
    `Family WhatsApp: ${familyPhone}\n` +
    `Preferred language: ${language}`
  );
}

async function main() {
  line("TEST 1 — Well-formed setup request from an unknown number auto-registers a new parent");
  let sentTo = null;
  let sentBody = null;
  const originalSendPlainText = wa.sendPlainText;
  wa.sendPlainText = async (to, body) => { sentTo = to; sentBody = body; return originalSendPlainText(to, body); };

  const msgText = setupMessage({
    parentName: "Test Parent One",
    parentPhone: "+919888000001",
    familyName: "Test Family One",
    familyRelation: "Daughter",
    familyPhone: "+919888000002",
    language: "Hindi",
  });

  await webhook.handleIncomingMessages({
    entry: [{ changes: [{ value: { messages: [{ from: "919888000099", type: "text", text: { body: msgText } }] } }] }],
  });

  const parents1 = db.getParents();
  const created = parents1.find((p) => p.parentName === "Test Parent One");
  console.log(created
    ? "PASS — new parent record was created from the WhatsApp message."
    : "FAIL — no parent record was created.");
  if (created) {
    const familyOk = created.familyContacts[0].name === "Test Family One"
      && created.familyContacts[0].relation === "Daughter"
      && created.familyContacts[0].phone === "+919888000002";
    console.log(familyOk ? "PASS — family contact fields parsed correctly." : "FAIL — family contact fields wrong: " + JSON.stringify(created.familyContacts[0]));
    console.log(created.language === "hindi" ? "PASS — language normalized to lowercase \"hindi\"." : `FAIL — language was "${created.language}"`);
  }
  console.log(sentTo === "919888000099" ? "PASS — confirmation reply sent back to the sender's number." : `FAIL — confirmation was sent to "${sentTo}" instead.`);
  console.log(sentBody && sentBody.includes("Test Parent One") ? "PASS — confirmation message mentions the parent's name." : "FAIL — confirmation message missing/wrong.");

  line("TEST 2 — Re-sending the same setup request does NOT create a duplicate parent");
  const countBefore = db.getParents().length;
  await webhook.handleIncomingMessages({
    entry: [{ changes: [{ value: { messages: [{ from: "919888000099", type: "text", text: { body: msgText } }] } }] }],
  });
  const countAfter = db.getParents().length;
  console.log(countAfter === countBefore
    ? "PASS — duplicate setup request was recognized and ignored, no new record created."
    : `FAIL — parent count went from ${countBefore} to ${countAfter}, a duplicate was created.`);

  line("TEST 3 — A message that mentions setup but is missing required fields is NOT registered");
  const incompleteMsg = "New Kinglet setup request:\n\nParent name: Incomplete Parent\nPreferred language: English";
  const countBeforeIncomplete = db.getParents().length;
  await webhook.handleIncomingMessages({
    entry: [{ changes: [{ value: { messages: [{ from: "919888000077", type: "text", text: { body: incompleteMsg } }] } }] }],
  });
  const countAfterIncomplete = db.getParents().length;
  console.log(countAfterIncomplete === countBeforeIncomplete
    ? "PASS — incomplete setup message was NOT registered (fell through safely instead of half-creating a broken record)."
    : "FAIL — a broken parent record was created from an incomplete message.");

  wa.sendPlainText = originalSendPlainText;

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
