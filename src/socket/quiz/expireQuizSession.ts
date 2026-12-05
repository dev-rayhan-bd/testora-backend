import { Types } from "mongoose";
import { QuizSession } from "../../app/modules/quiz-session/quiz.session.model";
import { QUIZ_STATUS } from "../../app/modules/quiz-session/quiz.session.constant";

const expireSession = async (sessionId: string, userId: Types.ObjectId) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: userId,
    status: QUIZ_STATUS.IN_PROGRESS,
  }).select("startedAt durationSeconds attempts");

  if (!session) return;

  const attemptMap = new Map<string, any>();
  for (const a of session.attempts || []) {
    attemptMap.set(a.questionId.toString(), a);
  }
  const uniqueAttempts = Array.from(attemptMap.values());
  const correctCount = uniqueAttempts.filter((a) => a.isCorrect).length;
  const incorrectCount = uniqueAttempts.filter((a) => !a.isCorrect).length;
  const expireAt = new Date(
    new Date(session.startedAt).getTime() + session.durationSeconds * 1000
  );

  await QuizSession.updateOne(
    { _id: session._id, status: QUIZ_STATUS.IN_PROGRESS },
    {
      $set: {
        status: QUIZ_STATUS.COMPLETED,
        completedAt: expireAt < new Date() ? expireAt : new Date(),
        attempts: uniqueAttempts,
        correctCount,
        incorrectCount,
      },
    }
  );
};

export default expireSession;
