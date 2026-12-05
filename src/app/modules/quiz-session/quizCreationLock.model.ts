import { Schema, model } from "mongoose";

/**
 * Short-lived lock used to prevent duplicate quiz creation from repeated taps
 * or retries, across every server process (not only in memory).
 *
 * - `key` is unique: only one request can hold the lock for the same request shape.
 * - While the creation runs, `result` is empty; other requests wait.
 * - After success, `result` keeps the created/resumed session briefly so a
 *   retry gets the same session instead of a new one.
 * - `expiresAt` protects against a crashed process leaving a lock behind
 *   (checked explicitly, and cleaned up by the TTL index).
 */
export interface IQuizCreationLock {
  key: string;
  result?: unknown;
  expiresAt: Date;
}

const QuizCreationLockSchema = new Schema<IQuizCreationLock>(
  {
    key: { type: String, required: true, unique: true },
    result: { type: Schema.Types.Mixed, default: null },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false }
);

QuizCreationLockSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const QuizCreationLock = model<IQuizCreationLock>(
  "QuizCreationLock",
  QuizCreationLockSchema
);
