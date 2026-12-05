import { Types } from "mongoose";
import { BadRequestError, NotFoundError } from "../../app/errors/request/apiError";
import Question from "../../app/modules/question/question.model";
import { QuizSession } from "../../app/modules/quiz-session/quiz.session.model";
import { completeIfExpired } from "../../app/modules/quiz-session/quiz.session.utils";



const getQuestion = async (sessionId: string, userId: Types.ObjectId, index: number) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: userId,
  }).select("status mode startedAt durationSeconds questionIds totalQuestions attempts markedQuestionIds passageQuestionMap currentIndex");

  if (!session) throw new NotFoundError("Session not found.");
  // Time ran out but the cron hasn't run yet → complete it now, never serve another question
  if (await completeIfExpired(session)) throw new BadRequestError("Quiz is not in progress.");
  if (session.status !== "in_progress") throw new BadRequestError("Quiz is not in progress.");
  if (index >= session.totalQuestions) throw new BadRequestError("No more questions.");

  // Persist current question index & last activity timestamp in database so user resumes from here if app closes
  if (index >= 0 && index < session.totalQuestions) {
    await QuizSession.updateOne(
      { _id: session._id },
      { $set: { currentIndex: index, lastActivityAt: new Date() } }
    );
  }

  const questionId = session.questionIds[index];

  const question = await Question.findById(questionId)
    .select("-correctOptionIndex -explanation -status -isActive -createdAt -updatedAt")
    .populate("passage", "title content passageImageUrl passageCode")
    .populate("subject", "name nameInEnglish nameInAlbanian slug");
  if (!question) throw new NotFoundError("Question not found.");

  const existingAttempt = session.attempts.find(
    (a) => a.questionId.toString() === questionId.toString()
  );

  const isMarked = session.markedQuestionIds.some(
    (id) => id.toString() === questionId.toString()
  );

  // ── Previous question ──
  let previousQuestion = null;
  if (index > 0) {
    const prevQuestionId = session.questionIds[index - 1];
    const prevAttempt = session.attempts.find(
      (a) => a.questionId.toString() === prevQuestionId.toString()
    );
    previousQuestion = {
      index: index - 1,
      questionId: prevQuestionId,
      selectedOptionIndex: prevAttempt?.selectedOptionIndex ?? null,
    };
  }

  // ── Passage ──
  // passageQuestionMap থেকে range নাও — DB query নেই
  let passageData = null;
  if (question.passage) {
    const passageObj = question.passage as any;
    const passageId = passageObj._id.toString();

    const passageMapEntry = session.passageQuestionMap?.find(
      (p) => p.passageId.toString() === passageId
    );

    // এই passage-এর প্রথম question কিনা
    const isFirstOfPassage = passageMapEntry
      ? index + 1 === passageMapEntry.start   // start 1-based
      : false;

    const pImg = passageObj.passageImageUrl ?? null;
    passageData = {
      _id: passageObj._id,
      passageCode: passageObj.passageCode ?? null,
      title: passageObj.title ?? null,
      content: passageObj.content ?? null,
      passageImageUrl: pImg,
      passageImage: pImg,
      imageUrl: pImg,
      questionRange: passageMapEntry
        ? { from: passageMapEntry.start, to: passageMapEntry.end }
        : null,
    };
  }

  const qImg = question.questionImageUrl ?? null;
  const expImg = (question as any).explanationImageUrl ?? null;
  const options = (question.options || []).map((opt: any) => ({
    text: opt.text || "",
    imageUrl: opt.imageUrl ?? null,
    optionImage: opt.imageUrl ?? null,
    optionImageUrl: opt.imageUrl ?? null,
  }));

  return {
    index,
    totalQuestions: session.totalQuestions,
    questionId: question._id,
    questionText: question.questionText,
    questionImage: qImg,
    questionImageUrl: qImg,
    imageUrl: qImg,
    explanation: (question as any).explanation ?? null,
    explanationImageUrl: expImg,
    explanationImage: expImg,
    subjectName: (question.subject as any)?.name ?? null,
    subject: question.subject ? {
      _id: (question.subject as any)._id,
      name: (question.subject as any).name,
      nameInEnglish: (question.subject as any).nameInEnglish,
      nameInAlbanian: (question.subject as any).nameInAlbanian,
      slug: (question.subject as any).slug,
    } : null,
    options,
    passage: passageData,
    selectedOptionIndex: existingAttempt?.selectedOptionIndex ?? null,
    isMarked,
    previousQuestion,
  };
};


export default getQuestion;
