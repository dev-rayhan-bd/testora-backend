import { Types } from "mongoose";
import { IQuizSession } from "./quiz.session.interface";
import { QuizSession } from "./quiz.session.model";

export function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function getRemaining(session: Pick<IQuizSession, "startedAt" | "durationSeconds">): number {
  const expireAt = session.startedAt.getTime() + session.durationSeconds * 1000;
  console.log({ expireAt })
  return Math.max(0, (expireAt - Date.now()) / 1000);
}


/**
 * If a TIMED in-progress session has run out of time, complete it right now
 * (same result the cron would produce) and return true.
 * Lets every socket action react at once instead of waiting up to a minute for the cron.
 * The session must have status, mode, startedAt, durationSeconds and attempts loaded.
 */
export async function completeIfExpired(
  session: Pick<IQuizSession, "_id" | "status" | "mode" | "startedAt" | "durationSeconds" | "attempts">
): Promise<boolean> {
  if (session.status !== "in_progress") return false;
  const isUntimed = session.mode === "untimed" || session.durationSeconds >= 86400;
  if (isUntimed || getRemaining(session) > 0) return false;

  const attemptMap = new Map<string, any>();
  for (const a of session.attempts || []) {
    attemptMap.set(a.questionId.toString(), a);
  }
  const uniqueAttempts = Array.from(attemptMap.values());
  const expireAt = new Date(new Date(session.startedAt).getTime() + session.durationSeconds * 1000);

  await QuizSession.updateOne(
    { _id: session._id, status: "in_progress" },
    {
      $set: {
        status: "completed",
        completedAt: expireAt,
        attempts: uniqueAttempts,
        correctCount: uniqueAttempts.filter((a) => a.isCorrect).length,
        incorrectCount: uniqueAttempts.filter((a) => !a.isCorrect).length,
      },
    }
  );
  return true;
}

export function calcElapsed(lastActiveAt: Date, remaining: number): number {
  const raw = (Date.now() - lastActiveAt.getTime()) / 1000;
  return Math.min(raw, remaining);
}

// 50 questions, 3 subjects → [17, 17, 16]

export function splitCountBySubject(total: number, subjectCount: number): number[] {
  const base = Math.floor(total / subjectCount);
  const remainder = total % subjectCount;
  return Array.from({ length: subjectCount }, (_, i) =>
    i < remainder ? base + 1 : base
  );
}

export function sortWithPassage(
  questions:any[]
) {
  const withPassage = questions.filter((q) => q.passage);
  const withoutPassage = questions.filter((q) => !q.passage);

  const passageMap = new Map<string, typeof withPassage>();
  for (const q of withPassage) {
    const key = q.passage!.toString();
    if (!passageMap.has(key)) passageMap.set(key, []);
    passageMap.get(key)!.push(q);
  }

  const sortedPassageGroups = [...passageMap.values()].map((group) =>
    group.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  );

  return [...sortedPassageGroups.flat(), ...withoutPassage];
}