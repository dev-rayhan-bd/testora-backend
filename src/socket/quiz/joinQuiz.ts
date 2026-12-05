import { Types } from "mongoose";
import { QuizSession } from "../../app/modules/quiz-session/quiz.session.model";
import { NotFoundError } from "../../app/errors/request/apiError";
import { getRemaining } from "../../app/modules/quiz-session/quiz.session.utils";
import { QUIZ_STATUS } from "../../app/modules/quiz-session/quiz.session.constant";

const joinQuiz = async (sessionId: string, userId: Types.ObjectId) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: userId,
  });

  if (!session) throw new NotFoundError("Session not found.");

  const isUntimed = session.mode === "untimed" || session.durationSeconds >= 86400;

  if (
    session.status === QUIZ_STATUS.COMPLETED ||
    session.status === QUIZ_STATUS.EXPIRED
  ) {
    return {
      sessionId: session._id,
      status: QUIZ_STATUS.COMPLETED,
      isCompleted: true,
      totalQuestions: session.totalQuestions,
      durationSeconds: session.durationSeconds,
      remainingSeconds: 0,
      isUntimed,
      mode: session.mode || (isUntimed ? "untimed" : "timed"),
      currentIndex: session.currentIndex,
      currentQuestionId: session.questionIds[session.currentIndex],
      correctCount: session.correctCount,
      incorrectCount: session.incorrectCount,
    };
  }

  const remaining = isUntimed ? 0 : getRemaining(session);
  if (!isUntimed && remaining <= 0) {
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
          completedAt: expireAt,
          attempts: uniqueAttempts,
          correctCount,
          incorrectCount,
        },
      }
    );

    return {
      sessionId: session._id,
      status: QUIZ_STATUS.COMPLETED,
      isCompleted: true,
      totalQuestions: session.totalQuestions,
      durationSeconds: session.durationSeconds,
      remainingSeconds: 0,
      isUntimed,
      mode: session.mode || "timed",
      currentIndex: session.currentIndex,
      currentQuestionId: session.questionIds[session.currentIndex],
      correctCount,
      incorrectCount,
    };
  }

  await QuizSession.updateOne(
    { _id: session._id },
    { $set: { lastActivityAt: new Date() } }
  );

  return {
    sessionId: session._id,
    status: QUIZ_STATUS.IN_PROGRESS,
    isCompleted: false,
    totalQuestions: session.totalQuestions,
    durationSeconds: session.durationSeconds,
    remainingSeconds: isUntimed ? 0 : Math.floor(remaining),
    isUntimed,
    mode: session.mode || (isUntimed ? "untimed" : "timed"),
    currentIndex: session.currentIndex,
    currentQuestionId: session.questionIds[session.currentIndex],
    correctCount: session.correctCount,
    incorrectCount: session.incorrectCount,
  };
};

export default joinQuiz;