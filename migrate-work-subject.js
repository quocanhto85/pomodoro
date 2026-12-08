// Merge all "💼 Work (Savvy - Salesforce)" sessions into "💼 Work", then drop the old subject.
// Usage:
//   node migrate-work-subject.js --dry-run   # preview only
//   node migrate-work-subject.js             # apply
const fs = require("fs");
const path = require("path");
const { MongoClient } = require("mongodb");

const OLD_SUBJECT = "💼 Work (Savvy - Salesforce)";
const NEW_SUBJECT = "💼 Work";
const DB_NAME = "pomodoro_app";

function loadMongoUri() {
  if (process.env.MONGODB_URI) return process.env.MONGODB_URI;
  const envPath = path.join(__dirname, ".env.local");
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*MONGODB_URI\s*=\s*(.+?)\s*$/);
    if (m) return m[1].replace(/^["']|["']$/g, "");
  }
  throw new Error("MONGODB_URI not found in env or .env.local");
}

async function totalFor(sessions, subject) {
  const [row] = await sessions.aggregate([
    { $match: { subject } },
    { $group: { _id: null, total: { $sum: "$completedCount" }, docs: { $sum: 1 } } },
  ]).toArray();
  return row ?? { total: 0, docs: 0 };
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const client = new MongoClient(loadMongoUri());
  await client.connect();
  try {
    const db = client.db(DB_NAME);
    const sessions = db.collection("pomodoroSessions");

    // Guard against emoji/spacing mismatches: show every subject containing "Work".
    const workLike = await sessions.distinct("subject", { subject: /Work/ });
    console.log("Subjects containing 'Work':", workLike.map((s) => JSON.stringify(s)).join(", "));
    if (!workLike.includes(NEW_SUBJECT)) {
      throw new Error(`Target subject ${JSON.stringify(NEW_SUBJECT)} not found — check exact spelling.`);
    }

    const before = {
      old: await totalFor(sessions, OLD_SUBJECT),
      new: await totalFor(sessions, NEW_SUBJECT),
    };
    console.log(`Before: old=${before.old.total} pomos (${before.old.docs} docs), new=${before.new.total} pomos (${before.new.docs} docs)\n`);

    const oldDocs = await sessions.find({ subject: OLD_SUBJECT }).toArray();
    let merged = 0;
    let renamed = 0;

    for (const oldDoc of oldDocs) {
      const dateStr = oldDoc.date instanceof Date ? oldDoc.date.toISOString().slice(0, 10) : String(oldDoc.date);
      const existing = await sessions.findOne({ userId: oldDoc.userId, date: oldDoc.date, subject: NEW_SUBJECT });

      if (existing) {
        // Same day already has a "Work" doc → add counts, delete the old doc.
        console.log(`  MERGE  ${oldDoc.userId} ${dateStr}: ${oldDoc.completedCount} + ${existing.completedCount} → ${oldDoc.completedCount + existing.completedCount}`);
        if (!dryRun) {
          await sessions.updateOne(
            { _id: existing._id },
            {
              $inc: { completedCount: oldDoc.completedCount },
              $set: { updatedAt: new Date() },
            }
          );
          await sessions.deleteOne({ _id: oldDoc._id });
        }
        merged++;
      } else {
        // No "Work" doc that day → just relabel the old doc.
        console.log(`  RENAME ${oldDoc.userId} ${dateStr}: count=${oldDoc.completedCount}`);
        if (!dryRun) {
          await sessions.updateOne(
            { _id: oldDoc._id },
            { $set: { subject: NEW_SUBJECT, updatedAt: new Date() } }
          );
        }
        renamed++;
      }
    }

    const hidden = db.collection("subjectPickerHidden");
    const hiddenRemoved = dryRun
      ? await hidden.countDocuments({ subjectName: OLD_SUBJECT })
      : (await hidden.deleteMany({ subjectName: OLD_SUBJECT })).deletedCount;

    console.log(`\nSessions merged: ${merged}`);
    console.log(`Sessions renamed: ${renamed}`);
    console.log(`subjectPickerHidden entries removed: ${hiddenRemoved}`);

    if (dryRun) {
      console.log(`Expected "${NEW_SUBJECT}" total after apply: ${before.old.total + before.new.total} pomos`);
      console.log("\n(DRY RUN — no changes written. Re-run without --dry-run to apply.)");
    } else {
      const after = {
        old: await totalFor(sessions, OLD_SUBJECT),
        new: await totalFor(sessions, NEW_SUBJECT),
      };
      console.log(`After:  old=${after.old.total} pomos (${after.old.docs} docs), new=${after.new.total} pomos (${after.new.docs} docs)`);
      const ok = after.old.docs === 0 && after.new.total === before.old.total + before.new.total;
      console.log(ok ? "✅ Totals check out." : "⚠️  Totals mismatch — investigate.");
    }
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
