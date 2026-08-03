// Builds the plain-language weekly / monthly summary that gets sent
// automatically to the family contact number (phone #2).

const db = require("./db");

const ITEM_LABELS = {
  food_morning: "Food",
  medication_morning: "Medication",
  water: "Hydration",
  walk: "Walk / exercise",
  vitals: "Vitals (BP/sugar)",
  wellbeing: "Wellbeing check-in",
  evening_family_call: "Evening family call reminder",
};

function summarize(parent, sinceDate, label) {
  const events = db.getLogSince(parent, sinceDate);
  const sentItems = events.filter((e) => e.status === "sent");
  const doneItems = events.filter((e) => e.status === "done");
  const missedItems = events.filter((e) => e.status === "not_yet" || e.status === "escalated");
  // Replies that came back but didn't match "done"/"not yet" (garbled voice
  // note, unrecognized phrasing, etc.). These used to be logged but never
  // actually shown in this report — a real gap, since the family reading
  // this message never saw them. Surfaced explicitly below now.
  const unclearItems = events.filter((e) => e.status === "unrecognized_text" || e.status === "unrecognized_voice");

  const total = sentItems.length;
  const completed = doneItems.length;
  const missed = missedItems.length;
  const unclear = unclearItems.length;

  const missedBreakdown = {};
  missedItems.forEach((e) => {
    missedBreakdown[e.item] = (missedBreakdown[e.item] || 0) + 1;
  });

  let lines = [];
  lines.push(`*Kinglet ${label} summary — ${parent.parentName}*`);
  lines.push("");
  lines.push(`Check-ins completed: ${completed}/${total || 0}`);
  if (missed > 0) {
    lines.push(`Missed / no response: ${missed}`);
    Object.entries(missedBreakdown).forEach(([item, count]) => {
      lines.push(`  • ${ITEM_LABELS[item] || item}: missed ${count}x`);
    });
  } else if (total > 0) {
    lines.push(`No missed check-ins this period — nice.`);
  } else {
    lines.push(`No check-in activity logged yet for this period.`);
  }
  if (unclear > 0) {
    lines.push(`Replies received but not understood: ${unclear} — worth a direct call to check in.`);
  }
  lines.push("");
  lines.push(`This is an automatic summary from Kinglet. Reply "report" anytime for an on-demand update.`);

  return lines.join("\n");
}

function weeklyReport(parent) {
  const since = new Date();
  since.setDate(since.getDate() - 7);
  return summarize(parent, since, "Weekly");
}

function monthlyReport(parent) {
  const since = new Date();
  since.setMonth(since.getMonth() - 1);
  return summarize(parent, since, "Monthly");
}

module.exports = { weeklyReport, monthlyReport, summarize, ITEM_LABELS };
