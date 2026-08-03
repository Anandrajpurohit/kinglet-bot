// Onboarding script — registers the two numbers Kinglet needs:
//   1) the parent's WhatsApp number (receives daily check-ins)
//   2) the family contact's number (kid / spouse / grandkid — receives
//      escalation alerts and the weekly/monthly report)
//
// Usage (command-line flags, no interactive prompts — reliable to run
// from any shell):
//
//   node onboarding.js \
//     --parentName "Meena Sharma" --parentPhone "+919000000001" \
//     --familyName "Rohit Sharma" --familyPhone "+919000000002" --familyRelation "son" \
//     --language hindi
//
// Any check-in time can be overridden too, e.g. --walk "17:30"

const db = require("./lib/db");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const key = argv[i].slice(2);
      const value = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : "true";
      args[key] = value;
      i++;
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  const required = ["parentName", "parentPhone", "familyName", "familyPhone"];
  const missing = required.filter((k) => !args[k]);
  if (missing.length) {
    console.error(`Missing required fields: ${missing.join(", ")}`);
    console.error(`\nExample:\n  node onboarding.js --parentName "Meena Sharma" --parentPhone "+919000000001" --familyName "Rohit Sharma" --familyPhone "+919000000002" --familyRelation "son" --language hindi\n`);
    process.exit(1);
  }

  const checkins = {};
  ["food_morning", "medication_morning", "water", "walk", "vitals", "wellbeing", "evening_family_call"].forEach((k) => {
    if (args[k]) checkins[k] = args[k];
  });

  const parent = db.addParent({
    parentName: args.parentName,
    parentPhone: args.parentPhone,
    familyName: args.familyName,
    familyPhone: args.familyPhone,
    familyRelation: args.familyRelation || "family member",
    language: args.language || "hindi",
    checkins: Object.keys(checkins).length ? checkins : undefined,
  });

  console.log("\n✅ Kinglet setup complete.\n");
  console.log(`Parent (number #1):        ${parent.parentName} — ${parent.parentPhone}`);
  console.log(`Family contact (number #2): ${parent.familyContacts[0].name} (${parent.familyContacts[0].relation}) — ${parent.familyContacts[0].phone}`);
  console.log(`Language:                   ${parent.language}`);
  console.log(`Check-in schedule:`);
  Object.entries(parent.checkins).forEach(([k, v]) => console.log(`  - ${k}: ${v}`));
  console.log(`\nSaved to ${db.DATA_FILE}`);
  console.log(`\nStart the bot with:  node index.js`);
}

main();
