import { Types } from "mongoose";
import { QuizSession } from "../../app/modules/quiz-session/quiz.session.model";
import { getRemaining } from "../../app/modules/quiz-session/quiz.session.utils";
import { BadRequestError, NotFoundError } from "../../app/errors/request/apiError";
import Question from "../../app/modules/question/question.model";

export interface SubmitAnswerPayload {
  sessionId: string;
  questionId: string;
  selectedOptionIndex: number;
}

const submitAnswer = async (
  user: { _id: Types.ObjectId },
  payload: SubmitAnswerPayload
) => {
  const { sessionId, questionId, selectedOptionIndex } = payload;

  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: user._id,
  });

  if (!session) throw new NotFoundError("Session not found.");
  if (session.status !== "in_progress") {
    throw new BadRequestError("Quiz is not in progress.");
  }

  const isUntimed = session.mode === "untimed" || session.durationSeconds >= 86400;
  const remaining = isUntimed ? 0 : getRemaining(session);
  if (!isUntimed && remaining <= 0) {
    const attemptMap = new Map<string, any>();
    for (const a of session.attempts || []) {
      attemptMap.set(a.questionId.toString(), a);
    }
    const uniqueAttempts = Array.from(attemptMap.values());
    const correctCount = uniqueAttempts.filter((a) => a.isCorrect).length;
    const incorrectCount = uniqueAttempts.filter((a) => !a.isCorrect).length;

    await QuizSession.updateOne(
      { _id: session._id },
      {
        $set: {
          status: "completed",
          completedAt: new Date(
            new Date(session.startedAt).getTime() + session.durationSeconds * 1000
          ),
          attempts: uniqueAttempts,
          correctCount,
          incorrectCount,
        },
      }
    );
    throw new BadRequestError("QUIZ_EXPIRED");
  }

  const question = await Question.findById(questionId).select(
    "correctOptionIndex subject"
  );
  if (!question) throw new NotFoundError("Question not found.");

  const isCorrect = question.correctOptionIndex === selectedOptionIndex;
  const now = new Date();

  const existingAttemptIndex = session.attempts.findIndex(
    (a) => a.questionId.toString() === questionId
  );

  // Deduplicate attempts by questionId and recompute counters from final attempts
  // to prevent any double-counting or race conditions on answer changes.
  const attemptMap = new Map<string, any>();
  for (const a of session.attempts) {
    attemptMap.set(a.questionId.toString(), a);
  }
  attemptMap.set(questionId.toString(), {
    questionId: new Types.ObjectId(questionId),
    subjectId: question.subject,
    selectedOptionIndex,
    isCorrect,
    answeredAt: now,
  });

  const updatedAttempts = Array.from(attemptMap.values());
  const correctCount = updatedAttempts.filter((a) => a.isCorrect).length;
  const incorrectCount = updatedAttempts.filter((a) => !a.isCorrect).length;

  await QuizSession.updateOne(
    { _id: session._id },
    {
      $set: {
        attempts: updatedAttempts,
        correctCount,
        incorrectCount,
        lastActivityAt: now,
      },
    }
  );

  return {
    isCorrect,
    correctOptionIndex: question.correctOptionIndex,
    remainingSeconds: isUntimed ? 0 : Math.floor(remaining),
    isUpdated: existingAttemptIndex !== -1,
  };
};

export default submitAnswer;
