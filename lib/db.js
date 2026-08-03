// Tiny JSON-file datastore. No external DB needed for a pilot of a few
// families — this file is the entire "database". Easy to inspect by hand.

const fs = require("fs");
const path = require("path");

// Overridable via KINGLET_DATA_FILE — used by test_scenario.js so tests run
// against a throwaway file instead of your real family data.
const DATA_FILE = process.env.KINGLET_DATA_FILE || path.join(__dirname, "..", "data", "parents.json");

function loadAll() {
  if (!fs.existsSync(DATA_FILE)) return { parents: [] };
  const raw = fs.readFileSync(DATA_FILE, "utf8").trim();
  if (!raw) return { parents: [] };
  return JSON.parse(raw);
}

function saveAll(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function addParent(profile) {
  const data = loadAll();
  const id = "p" + (data.parents.length + 1) + "_" + Date.now();
  const parent = {
    id,
    parentName: profile.parentName,
    parentPhone: profile.parentPhone,
    language: profile.language || "hindi",
    // familyContacts is an array so more than one number can be added later,
    // but the default setup flow registers exactly one: number #2.
    familyContacts: [
      { name: profile.familyName, phone: profile.familyPhone, relation: profile.familyRelation || "family member" },
    ],
    checkins: profile.checkins || {
      food_morning: "08:00",
      medication_morning: "08:30",
      water: "11:00",
      walk: "17:00",
      vitals: "09:30",
      wellbeing: "19:00",
      evening_family_call: "20:30",
    },
    // WhatsApp only allows free-form messages (our normal button/text
    // check-ins and alerts) to a number that has messaged us within the
    // last 24 hours — outside that window, Meta requires a pre-approved
    // message template instead, or the send is rejected outright. These
    // track when each number last messaged us, so the scheduler knows
    // which kind of message it's allowed to send. Null = never messaged us.
    parentLastInboundAt: null,
    familyLastInboundAt: null,
    // in-memory-style log of every check-in event, persisted to disk
    log: [],
    createdAt: new Date().toISOString(),
  };
  data.parents.push(parent);
  saveAll(data);
  return parent;
}

function getParents() {
  return loadAll().parents;
}

function getParentById(id) {
  return loadAll().parents.find((p) => p.id === id);
}

function getParentByPhone(phone) {
  return loadAll().parents.find((p) => p.parentPhone === phone);
}

function updateParent(id, mutateFn) {
  const data = loadAll();
  const parent = data.parents.find((p) => p.id === id);
  if (!parent) return null;
  mutateFn(parent);
  saveAll(data);
  return parent;
}

// Record that a check-in message was sent (status: "sent"), or that a reply
// came back (status: "done" / "not_yet"), or that it was escalated.
function logEvent(parentId, item, status, extra = {}) {
  return updateParent(parentId, (parent) => {
    parent.log.push({
      item,
      status, // "sent" | "done" | "not_yet" | "escalated" | "no_reply_followup"
      at: new Date().toISOString(),
      ...extra,
    });
  });
}

function getLogSince(parent, sinceDate) {
  return parent.log.filter((e) => new Date(e.at) >= sinceDate);
}

// Call whenever an inbound WhatsApp message arrives, so we know the 24-hour
// free-form-messaging session with that number is open again. `who` is
// "parent" or "family" — the two numbers Kinglet ever talks to.
function touchInbound(parentId, who) {
  return updateParent(parentId, (parent) => {
    const field = who === "family" ? "familyLastInboundAt" : "parentLastInboundAt";
    parent[field] = new Date().toISOString();
  });
}

module.exports = {
  DATA_FILE,
  loadAll,
  saveAll,
  addParent,
  getParents,
  getParentById,
  getParentByPhone,
  updateParent,
  logEvent,
  getLogSince,
  touchInbound,
};
