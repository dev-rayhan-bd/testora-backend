import { QuizSession } from "../app/modules/quiz-session/quiz.session.model";
import cron from "node-cron";

/**
 * Periodically checks for expired TIMED quiz sessions and auto-submits them
 * (marks as completed with final counters recomputed from attempts),
 * even if the user closed the app before the timer ran out.
 * Untimed sessions (mode === "untimed" or durationSeconds >= 86400) are never expired.
 */
export const initializeQuizCrons = () => {
  cron.schedule("* * * * *", async () => {
    try {
      const now = new Date();

      const expiredTimedSessions = await QuizSession.find({
        status: "in_progress",
        mode: { $ne: "untimed" },
        durationSeconds: { $lt: 86400 },
        $expr: {
          $lt: [
            {
              $add: [
                "$startedAt",
                { $multiply: ["$durationSeconds", 1000] },
              ],
            },
            now,
          ],
        },
      }).select("_id startedAt durationSeconds attempts");

      if (expiredTimedSessions.length === 0) return;

      const bulkOps = expiredTimedSessions.map((s) => {
        const expireAt = new Date(
          new Date(s.startedAt).getTime() + s.durationSeconds * 1000
        );
        const attemptMap = new Map<string, any>();
        for (const a of s.attempts || []) {
          attemptMap.set(a.questionId.toString(), a);
        }
        const uniqueAttempts = Array.from(attemptMap.values());
        const correctCount = uniqueAttempts.filter((a) => a.isCorrect).length;
        const incorrectCount = uniqueAttempts.filter((a) => !a.isCorrect).length;

        return {
          updateOne: {
            filter: { _id: s._id, status: "in_progress" as const },
            update: {
              $set: {
                status: "completed" as const,
                completedAt: expireAt,
                attempts: uniqueAttempts,
                correctCount,
                incorrectCount,
              },
            },
          },
        };
      });

      const result = await QuizSession.bulkWrite(bulkOps);
      if (result.modifiedCount > 0) {
        console.log(
          `[Cron Job] Auto-submitted ${result.modifiedCount} expired timed quiz sessions.`
        );
      }
    } catch (error) {
      console.error("[Cron Job Error] Failed to auto-submit expired sessions:", error);
    }
  });
};
