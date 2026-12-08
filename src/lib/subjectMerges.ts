import type { Db } from "mongodb";

/** Retired subject → subject its history is folded into. */
export const SUBJECT_MERGES: Record<string, string> = {
    "💼 Work (Savvy - Salesforce)": "💼 Work",
};

let done: Promise<string[]> | null = null;

/**
 * Folds retired subjects into their replacement, summing counts per day.
 * Idempotent: once the old docs are gone it finds nothing. Runs at most once
 * per server instance (retried on failure), so reads can call it freely.
 */
export function ensureSubjectsMerged(db: Db): Promise<string[]> {
    done ??= mergeRetiredSubjects(db).catch((err) => {
        done = null;
        throw err;
    });
    return done;
}

async function mergeRetiredSubjects(db: Db): Promise<string[]> {
    const collection = db.collection("pomodoroSessions");
    const results: string[] = [];

    for (const [oldSubject, newSubject] of Object.entries(SUBJECT_MERGES)) {
        const oldDocs = await collection.find({ subject: oldSubject }).toArray();
        let moved = 0;
        for (const doc of oldDocs) {
            const now = new Date();
            await collection.updateOne(
                { userId: doc.userId, date: doc.date, subject: newSubject },
                {
                    $inc: { completedCount: doc.completedCount ?? 0 },
                    $set: { updatedAt: now },
                    $setOnInsert: {
                        userId: doc.userId,
                        date: doc.date,
                        month: doc.month,
                        year: doc.year,
                        subject: newSubject,
                        createdAt: doc.createdAt ?? now,
                    },
                },
                { upsert: true }
            );
            await collection.deleteOne({ _id: doc._id });
            moved += doc.completedCount ?? 0;
        }
        const hidden = await db.collection("subjectPickerHidden")
            .deleteMany({ subjectName: oldSubject });
        results.push(
            `Merged ${oldDocs.length} "${oldSubject}" docs (${moved} pomos) into "${newSubject}", ` +
            `removed ${hidden.deletedCount} picker-hidden entries`
        );
    }
    return results;
}
