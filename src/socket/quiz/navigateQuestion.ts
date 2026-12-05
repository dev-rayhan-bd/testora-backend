import { Types } from "mongoose";
import { BadRequestError, NotFoundError } from "../../app/errors/request/apiError";
import { QuizSession } from "../../app/modules/quiz-session/quiz.session.model";
import getQuestion from "./getQuestion";
import { completeIfExpired } from "../../app/modules/quiz-session/quiz.session.utils";


const navigateQuestion = async(
    sessionId: string,
    userId:    Types.ObjectId,
    index:     number
  ) =>{
    const session = await QuizSession.findOne({
      _id:  new Types.ObjectId(sessionId),
      user: userId,
    }).select("status mode startedAt durationSeconds attempts totalQuestions questionIds");

    if (!session)                         throw new NotFoundError("Session not found.");
    if (await completeIfExpired(session)) throw new BadRequestError("Quiz is not in progress.");
    if (session.status !== "in_progress") throw new BadRequestError("Quiz is not in progress.");
    if (index < 0 || index >= session.totalQuestions) {
      throw new BadRequestError("Invalid question index.");
    }
 
    // currentIndex ও lastActivityAt update করো
    await QuizSession.updateOne(
      { _id: session._id },
      { $set: { currentIndex: index, lastActivityAt: new Date() } }
    );
 
    // question data return করো
    return getQuestion(sessionId, userId, index);
  }

  export default navigateQuestion;