
import { Types } from "mongoose";
import { TExamTypes, EXAM_TYPES } from "../../../interfaces";
import { BadRequestError, ForbiddenError, NotFoundError } from "../../errors/request/apiError";
import { getUserEntitlements, isUserEntitledToTest } from "../../../helpers/entitlements";
import Question from "../question/question.model";
import Subscription from "../subscription/subscription.model";
import Test from "../test/test.model";
import { IUser } from "../user/user.interface";
import { QUIZ_STATUS } from "./quiz.session.constant";
import { QuizSession } from "./quiz.session.model";
import { getRemaining, shuffle, sortWithPassage, splitCountBySubject } from "./quiz.session.utils";
import { sortExamQuestionsDeterministic } from "../../../helpers/questionOrder";
import { TFullSimulationPayload, TQuizSessionPayload } from "./quiz.session.zod";
import Department from "../department/department.model";
import Subject from "../subject/subject.model";
import Faculty from "../faculty/faculty.model";



const getOfficialQuizzes = async (user: IUser, query: Record<string, unknown>) => {
  const { page, limit, departments } = query;

  console.log({departments})
  const pageNumber = parseInt(page as string) || 1;
  const limitNumber = parseInt(limit as string) || 10;
  const skip = (pageNumber - 1) * limitNumber;

  const testQuery: any = {
    examType: user.plan,
    testType: "official",
    isActive: true,
  };

  const dept = query.departments || query.department || query.departmentId;
  if (dept) {
    const rawDeptIds = Array.isArray(dept) ? dept : [dept];
    const validDeptIds = rawDeptIds
      .filter((id) => typeof id === "string" && Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));

    const activeDepts = await Department.find({
      _id: { $in: validDeptIds },
      isActive: true,
    }).select("_id");

    testQuery.departments = { $in: activeDepts.map((d) => d._id) };
  } else if (user.plan === EXAM_TYPES.ENTRANCE_EXAM && user.faculty) {
    const facultyDoc = await Faculty.findOne({
      name: { $regex: new RegExp(`^${user.faculty}$`, "i") },
      isActive: true,
    }).select("_id");
    if (facultyDoc) {
      testQuery.faculty = facultyDoc._id;
    }
  }

  const [quizzes, totalQuizzes] = await Promise.all([
    Test.find(testQuery)
      .select("title totalQuestions subjects departments mandatorySubjects electiveSubjects year durationMinutes")
      .sort({ year: -1, createdAt: -1 })
      .skip(skip)
      .limit(limitNumber)
      .lean(),
    Test.countDocuments(testQuery)
  ]);

  const totalPages = Math.ceil(totalQuizzes / limitNumber);
  const formattedQuizes = await Promise.all(
    quizzes.map(async (quiz) => {
      let effectiveTotal = quiz.totalQuestions || 0;
      const hasElectives = Boolean(quiz.electiveSubjects && quiz.electiveSubjects.length > 0);

      if (hasElectives) {
        const [mandatoryCount, oneElectiveCount] = await Promise.all([
          Question.countDocuments({ testIds: quiz._id, isMandatory: true, isActive: true }),
          quiz.electiveSubjects && quiz.electiveSubjects.length > 0
            ? Question.countDocuments({ testIds: quiz._id, subject: quiz.electiveSubjects[0], isActive: true })
            : 0,
        ]);
        if (mandatoryCount > 0 || oneElectiveCount > 0) {
          effectiveTotal = mandatoryCount + oneElectiveCount;
        }
      }

      return {
        _id: quiz._id,
        title: quiz.title,
        totalQuestions: effectiveTotal,
        studentTotalQuestions: effectiveTotal,
        rawTotalQuestions: quiz.totalQuestions,
        mandatorySubjectsCount: quiz.mandatorySubjects?.length || 0,
        electiveSubjectsCount: quiz.electiveSubjects?.length || 0,
        totalSubjectsCount: hasElectives ? (quiz.mandatorySubjects?.length || 0) + 1 : ((quiz.subjects as any[])?.length || 0),
        hasElectives,
        durationMinutes: (quiz as any).durationMinutes || null,
        subjects: quiz.subjects,
        departments: quiz.departments,
      };
    })
  );

  return {
    meta: {
      page: pageNumber,
      limit: limitNumber,
      total: totalQuizzes,
      totalPages: totalPages
    },
    data: formattedQuizes
  };
}


// get additional quizzes
const getAdditionalQuizzes = async (user: IUser, query: Record<string, unknown>) => {
  const { page, limit, departments } = query;

  const pageNumber = parseInt(page as string) || 1;
  const limitNumber = parseInt(limit as string) || 10;
  const skip = (pageNumber - 1) * limitNumber;

  const testQuery: any = {
    examType: user.plan,
    testType: "additional",
    isActive: true,
  };

  const dept = query.departments || query.department || query.departmentId;
  if (dept) {
    const rawDeptIds = Array.isArray(dept) ? dept : [dept];
    const validDeptIds = rawDeptIds
      .filter((id) => typeof id === "string" && Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));

    const activeDepts = await Department.find({
      _id: { $in: validDeptIds },
      isActive: true,
    }).select("_id");

    testQuery.departments = { $in: activeDepts.map((d) => d._id) };
  } else if (user.plan === EXAM_TYPES.ENTRANCE_EXAM && user.faculty) {
    const facultyDoc = await Faculty.findOne({
      name: { $regex: new RegExp(`^${user.faculty}$`, "i") },
      isActive: true,
    }).select("_id");
    if (facultyDoc) {
      testQuery.faculty = facultyDoc._id;
    }
  }

  const [quizzes, totalQuizzes] = await Promise.all([
    Test.find(testQuery)
      .select("title totalQuestions subjects departments mandatorySubjects electiveSubjects year durationMinutes")
      .sort({ year: -1, createdAt: -1 })
      .skip(skip)
      .limit(limitNumber)
      .lean(),
    Test.countDocuments(testQuery)
  ]);

  const totalPages = Math.ceil(totalQuizzes / limitNumber);
  const formattedQuizes = await Promise.all(
    quizzes.map(async (quiz) => {
      let effectiveTotal = quiz.totalQuestions || 0;
      const hasElectives = Boolean(quiz.electiveSubjects && quiz.electiveSubjects.length > 0);

      if (hasElectives) {
        const [mandatoryCount, oneElectiveCount] = await Promise.all([
          Question.countDocuments({ testIds: quiz._id, isMandatory: true, isActive: true }),
          quiz.electiveSubjects && quiz.electiveSubjects.length > 0
            ? Question.countDocuments({ testIds: quiz._id, subject: quiz.electiveSubjects[0], isActive: true })
            : 0,
        ]);
        if (mandatoryCount > 0 || oneElectiveCount > 0) {
          effectiveTotal = mandatoryCount + oneElectiveCount;
        }
      }

      return {
        _id: quiz._id,
        title: quiz.title,
        totalQuestions: effectiveTotal,
        studentTotalQuestions: effectiveTotal,
        rawTotalQuestions: quiz.totalQuestions,
        mandatorySubjectsCount: quiz.mandatorySubjects?.length || 0,
        electiveSubjectsCount: quiz.electiveSubjects?.length || 0,
        totalSubjectsCount: hasElectives ? (quiz.mandatorySubjects?.length || 0) + 1 : ((quiz.subjects as any[])?.length || 0),
        hasElectives,
        durationMinutes: (quiz as any).durationMinutes || null,
        subjects: quiz.subjects,
        departments: quiz.departments,
      };
    })
  );

  return {
    meta: {
      page: pageNumber,
      limit: limitNumber,
      total: totalQuizzes,
      totalPages: totalPages
    },
    data: formattedQuizes
  };
}

// get max year and min year

const getYearRange = async () => {
  const result = await Test.aggregate([
    { $group: { _id: null, maxYear: { $max: "$year" }, minYear: { $min: "$year" } } }
  ]);
  console.log({result});
  return result[0] || { maxYear: null, minYear: null };
};

// get mandatory subjects

const getMandatorySubjects = async (user: IUser, testId: string) => {
  // Ekhane populate er por space diye shudhu darkari fields select kora hoyeche
  const test = await Test.findById(testId)
    .populate("mandatorySubjects", "name nameInEnglish nameInAlbanian")
    .populate("electiveSubjects", "name nameInEnglish nameInAlbanian")
    .populate("subjects", "name nameInEnglish nameInAlbanian")
    .lean();

  if (!test) throw new NotFoundError("Test not found.");

  const mapSubject = (sub: any) => ({
      _id: sub._id,
      name: user.language === 'english' ? sub.nameInEnglish : sub.nameInAlbanian,
  });

  const rawMandatory = (test.mandatorySubjects as any[]) || [];
  const rawElective = (test.electiveSubjects as any[]) || [];
  const rawSubjects = (test.subjects as any[]) || [];

  // Dynamically adapt: if test has no mandatory/elective split, all test subjects are mandatory
  const effectiveMandatory = rawMandatory.length > 0 ? rawMandatory : (rawElective.length === 0 ? rawSubjects : []);

  return {
    mandatorySubjects: effectiveMandatory.map(mapSubject),
    electiveSubjects: rawElective.map(mapSubject),
    durationMinutes: (test as any).durationMinutes || null,
    hasElectives: rawElective.length > 0,
  };
};

// start full simulation quiz
const startFullSimulationQuiz = async (user: IUser, testId: string, payload: TFullSimulationPayload) => {
  // ── Test khuje validate koro ──
  const test = await Test.findOne({
    _id: new Types.ObjectId(testId),
    isActive: true,
  })
    .populate("mandatorySubjects", "name nameInEnglish nameInAlbanian")
    .populate("electiveSubjects", "name nameInEnglish nameInAlbanian")
    .lean();

  if (!test) {
    throw new NotFoundError("Test not found.");
  }

  // ── 5-Tier Entitlement Guard ──
  if (test.access === "premium") {
    const entitlements = await getUserEntitlements(user);
    if (!isUserEntitledToTest(entitlements, test as any)) {
      throw new ForbiddenError("Upgrade your plan to access this content.");
    }
  }

  const requestedSubjectIds = (payload.subjects || []).map((id) => new Types.ObjectId(id));
  const requestedSubjectIdStrs = requestedSubjectIds.map((id) => id.toString());

  // Determine elective subject chosen, if any
  let electiveSubjectName = "";
  if (test.electiveSubjects && Array.isArray(test.electiveSubjects)) {
    const electiveDocs = test.electiveSubjects as any[];
    const matchedElectiveDoc = electiveDocs.find((es) =>
      requestedSubjectIdStrs.includes(es._id?.toString() || es.toString())
    );
    if (matchedElectiveDoc) {
      electiveSubjectName = user.language === "albanian"
        ? (matchedElectiveDoc.nameInAlbanian || matchedElectiveDoc.name)
        : (matchedElectiveDoc.nameInEnglish || matchedElectiveDoc.name);
    }
  }

  const sessionTitle = electiveSubjectName ? `${test.title} – ${electiveSubjectName}` : test.title;

  // ── Check if an unfinished session already exists for this exact test & subject combination ──
  const existingSameCombo = await QuizSession.findOne({
    user: user._id,
    testId: test._id,
    status: QUIZ_STATUS.IN_PROGRESS,
    ...(requestedSubjectIds.length > 0 ? { subjectIds: { $all: requestedSubjectIds, $size: requestedSubjectIds.length } } : {}),
  }).sort({ updatedAt: -1 });

  if (existingSameCombo) {
    const now = new Date();
    const isUntimedExisting = existingSameCombo.mode === "untimed" || existingSameCombo.durationSeconds >= 86400;
    const expireAt = new Date(existingSameCombo.startedAt).getTime() + existingSameCombo.durationSeconds * 1000;
    const remainingSeconds = isUntimedExisting ? 0 : Math.max(0, Math.floor((expireAt - now.getTime()) / 1000));

    if (isUntimedExisting || remainingSeconds > 0) {
      // Resume existing unfinished attempt
      return {
        sessionId: existingSameCombo._id,
        title: existingSameCombo.title || sessionTitle,
        totalQuestions: existingSameCombo.totalQuestions,
        durationSeconds: existingSameCombo.durationSeconds,
        remainingSeconds,
        isUntimed: isUntimedExisting,
        mode: existingSameCombo.mode || (isUntimedExisting ? "untimed" : "timed"),
        currentIndex: existingSameCombo.currentIndex,
        currentQuestionId: existingSameCombo.questionIds[existingSameCombo.currentIndex] || existingSameCombo.questionIds[0],
        isResumed: true,
      };
    } else {
      existingSameCombo.status = QUIZ_STATUS.EXPIRED;
      await existingSameCombo.save();
    }
  }

  const activeCount = await QuizSession.countDocuments({
    user: user._id,
    status: QUIZ_STATUS.IN_PROGRESS,
  });
  if (activeCount >= 5) {
    throw new BadRequestError(
      "You already have many active quiz sessions. Please complete or wait for them to expire."
    );
  }

  // ── Test-er testIds array e current test._id ase emon question khujo ──
  const query: any = {
    testIds: test._id,
    status: "published",
    isActive: true,
  };

  // 2. Jodi subjects thake ebong tar moddhe elements thake, tokhon query-te add koro
  if (payload.subjects && payload.subjects.length > 0) {
    query.subject = { $in: payload.subjects.map((id) => new Types.ObjectId(id)) };
  }

  if (payload.departments && payload.departments.length > 0) {
    query.departments = { $in: payload.departments.map((id) => new Types.ObjectId(id)) };
  }

  // 3. Ebar query object-ti find() er moddhe pass kore dao
  const questions = await Question.find(query)
    .select("_id subject passage order")
    .lean();

  if (questions.length === 0) {
    throw new NotFoundError("No active questions available for this test.");
  }

  // ── Deterministic original exam ordering (no randomization) ──
  const sorted = sortExamQuestionsDeterministic(questions as any[], test as any);

  const questionIds = sorted.map((q) => q._id);
  const totalQuestions = questionIds.length;
  const isUntimed = payload.mode === "untimed" || payload.isTimed === false;
  let durationSeconds: number;
  if (isUntimed) {
    durationSeconds = 86400; // 24 hours for untimed simulation
  } else if ((test as any).durationMinutes && (test as any).durationMinutes > 0) {
    durationSeconds = (test as any).durationMinutes * 60;
  } else {
    durationSeconds = totalQuestions * 60; // 1 min per question fallback
  }
  const startedAt = new Date();

  // ── questionSubjectMap ──
  const questionSubjectMap = sorted.map((q) => ({
    questionId: q._id,
    subjectId: q.subject,
  }));

  // ── passageQuestionMap ──
  const passageGroupMap = new Map
    <string,
      { questionIds: Types.ObjectId[]; start: number; end: number }
    >();

  sorted.forEach((q, idx) => {
    if (q.passage) {
      const key = q.passage.toString();
      const position = idx + 1; // 1-based

      if (!passageGroupMap.has(key)) {
        passageGroupMap.set(key, {
          questionIds: [],
          start: position,
          end: position,
        });
      }

      const entry = passageGroupMap.get(key)!;
      entry.questionIds.push(q._id);
      entry.end = position;
    }
  });

  const passageQuestionMap = [...passageGroupMap.entries()].map(
    ([passageId, data]) => ({
      passageId: new Types.ObjectId(passageId),
      questionIds: data.questionIds,
      start: data.start,
      end: data.end,
    })
  );

  const session = await QuizSession.create({
    user: user._id,
    testId: test._id,
    title: sessionTitle,
    mode: isUntimed ? "untimed" : "timed",
    examType: user.plan as TExamTypes,
    subjectIds: requestedSubjectIds,
    questionIds,
    totalQuestions,
    durationSeconds,
    correctCount: 0,
    incorrectCount: 0,
    currentIndex: 0,
    markedQuestionIds: [],
    questionSubjectMap,
    passageQuestionMap,
    status: QUIZ_STATUS.IN_PROGRESS,
    startedAt,
  });

  return {
    sessionId: (session as any)._id,
    title: sessionTitle,
    totalQuestions,
    durationSeconds,
    remainingSeconds: isUntimed ? 0 : durationSeconds,
    isUntimed,
    mode: isUntimed ? "untimed" : "timed",
    currentIndex: 0,
    currentQuestionId: questionIds[0],
  };
};


// start quiz session
const startQuiz = async (user: IUser, payload: TQuizSessionPayload) => {
  const {
    subjectIds, facultyId,
    departmentIds, questionCount, year,
  } = payload;

  // একটাই in_progress session থাকতে পারবে
  const existing = await QuizSession.find({
    user: user._id,
    status: QUIZ_STATUS.IN_PROGRESS,
  });

  if (existing.length > 3) {
    throw new BadRequestError(
      "You already have many active quiz sessions. Please complete or wait for them to expire."
    );
  }

  // ── 5-Tier Entitlement Guard ──
  const entitlements = await getUserEntitlements(user);

  // If provime, verify user is entitled to this faculty
  if (user.plan === EXAM_TYPES.ENTRANCE_EXAM || user.plan === "provime" || facultyId) {
    const targetFaculty = facultyId || user.faculty;
    if (targetFaculty) {
      const isEntitledFaculty = isUserEntitledToTest(entitlements, {
        access: "premium",
        examType: EXAM_TYPES.ENTRANCE_EXAM,
        faculty: targetFaculty,
      });
      if (entitlements.hasActiveSubscription && !isEntitledFaculty) {
        throw new ForbiddenError("Upgrade your plan to access this content.");
      }
    }
  }

  // If year is specified and user has no active entitlement for this plan
  if (year) {
    const isEntitledForPlan = entitlements.purchasedPlans.includes(user.plan as string);
    if (!entitlements.hasActiveSubscription || !isEntitledForPlan) {
      const freeTestForYear = await Test.findOne({
        examType: user.plan as any,
        year: Number(year),
        access: "free",
        isActive: true,
      });
      if (!freeTestForYear) {
        throw new ForbiddenError("Upgrade your plan to access this content.");
      }
    }
  }

  const isPremium = entitlements.hasActiveSubscription && entitlements.purchasedPlans.includes(user.plan as string);

  // ── Seen questions — completed + expired থেকে ──
  const seenAgg = await QuizSession.aggregate([
    {
      $match: {
        user: user._id,
        examType: user.plan,
        status: { $in: [QUIZ_STATUS.COMPLETED, QUIZ_STATUS.EXPIRED] },
      },
    },
    { $unwind: "$questionIds" },
    { $group: { _id: null, ids: { $addToSet: "$questionIds" } } },
  ]);
  const seenIds: Types.ObjectId[] = seenAgg[0]?.ids ?? [];

  // ── Subject-wise split: 50q, 3 subjects → [17, 17, 16] ──
  const counts = splitCountBySubject(questionCount, subjectIds.length);

  // base filter —
  const baseFilter: Record<string, unknown> = {
    examType: user.plan,
    status: "published",
    isActive: true,
  };

  // if premium has not free questions
  if (!isPremium) baseFilter.access = "free";
  if (year) baseFilter.year = Number(year);
  if (facultyId) baseFilter.faculty = new Types.ObjectId(facultyId);
  if (departmentIds?.length) {
    baseFilter.departments = {
      $in: departmentIds.map((id: string) => new Types.ObjectId(id)),
    };
  }

  // ── every subject different query ──
  const allQuestions: {
    _id: Types.ObjectId;
    subject: Types.ObjectId;
    passage?: Types.ObjectId;
    order?: number;
  }[] = [];

  for (let i = 0; i < subjectIds.length; i++) {
    const subjectId = new Types.ObjectId(subjectIds[i]);
    const neededCount = counts[i];

    // 1. Prioritize unseen questions first
    let qs = await Question.aggregate([
      {
        $match: {
          ...baseFilter,
          subject: subjectId,
          _id: { $nin: seenIds },
        },
      },
      { $sample: { size: neededCount } },
      { $project: { _id: 1, subject: 1, passage: 1, order: 1 } },
    ]);

    // 2. If unseen pool is exhausted before reaching neededCount, fill ONLY remaining slots
    //    from previously seen questions matching the exact same filters (never duplicating).
    if (qs.length < neededCount) {
      const remainingNeeded = neededCount - qs.length;
      const alreadyPickedIds = qs.map((q) => q._id);
      const seenFallback = await Question.aggregate([
        {
          $match: {
            ...baseFilter,
            subject: subjectId,
            _id: { $nin: alreadyPickedIds },
          },
        },
        { $sample: { size: remainingNeeded } },
        { $project: { _id: 1, subject: 1, passage: 1, order: 1 } },
      ]);
      qs = [...qs, ...seenFallback];
    }

    // passage questions serial wise sort
    const sorted = sortWithPassage(qs);
    allQuestions.push(...sorted);
  }

  if (allQuestions.length === 0) {
    throw new NotFoundError("No questions available for the selected filters.");
  }

  const questionIds = allQuestions.map((q) => q._id);
  const totalQuestions = questionIds.length;
  const isUntimed = payload.mode === "untimed" || payload.isTimed === false;
  let durationSeconds: number;
  if (isUntimed) {
    durationSeconds = 86400;
  } else if (payload.durationMinutes && Number(payload.durationMinutes) > 0) {
    durationSeconds = Number(payload.durationMinutes) * 60;
  } else {
    durationSeconds = totalQuestions * 60; // 1 min per question default (e.g. 10 questions = 600s / 10m)
  }
  const startedAt = new Date();

  const subjects = await Subject.find({ _id: { $in: subjectIds } }).select("name nameInAlbanian nameInEnglish");
  const subjectTitle = subjects.map((s: any) => user.language === 'english' ? s.nameInEnglish : s.nameInAlbanian || s.name).join(", ");

  // ── questionSubjectMap ──
  // completeQuiz-এ subject-wise grid-এর জন্য
  // unanswered questions-এরও subject জানা যাবে
  const questionSubjectMap = allQuestions.map((q) => ({
    questionId: q._id,
    subjectId: q.subject,
  }));

  // ── passageQuestionMap ──
  // getQuestion-এ dynamic questionRange calculate করতে লাগবে
  const passageGroupMap = new Map<string, { questionIds: Types.ObjectId[]; start: number; end: number }>();

  allQuestions.forEach((q, idx) => {
    if (q.passage) {
      const key = q.passage.toString();
      const position = idx + 1; // 1-based

      if (!passageGroupMap.has(key)) {
        passageGroupMap.set(key, {
          questionIds: [],
          start: position,
          end: position,
        });
      }

      const entry = passageGroupMap.get(key)!;
      entry.questionIds.push(q._id);
      entry.end = position; // শেষ question-এর position update
    }
  });

  const passageQuestionMap = [...passageGroupMap.entries()].map(
    ([passageId, data]) => ({
      passageId: new Types.ObjectId(passageId),
      questionIds: data.questionIds,
      start: data.start,
      end: data.end,
    })
  );

  const session = await QuizSession.create({
    user: user._id,
    title: subjectTitle || "Subject Practice",
    mode: isUntimed ? "untimed" : "timed",
    examType: user.plan as TExamTypes,
    subjectIds: subjectIds.map((id: string) => new Types.ObjectId(id)),
    ...(facultyId && { faculty: new Types.ObjectId(facultyId) }),
    ...(departmentIds?.length && { departmentIds: departmentIds.map((id: string) => new Types.ObjectId(id)) }),
    ...(year && { year: Number(year) }),
    questionIds,
    totalQuestions,
    durationSeconds,
    correctCount: 0,
    incorrectCount: 0,
    currentIndex: 0,
    markedQuestionIds: [],
    questionSubjectMap,
    passageQuestionMap,
    status: QUIZ_STATUS.IN_PROGRESS,
    startedAt,
  });

  return {
    sessionId: (session as any)._id,
    title: subjectTitle || "Subject Practice",
    totalQuestions,
    durationSeconds,
    remainingSeconds: isUntimed ? 0 : durationSeconds,
    isUntimed,
    mode: isUntimed ? "untimed" : "timed",
    currentIndex: 0,
    currentQuestionId: questionIds[0],
  };
};

// submit single answer

// complete quiz session
const completeQuiz = async (sessionId: string, user: IUser) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: user._id,
  }).populate("questionSubjectMap.subjectId", "name nameInEnglish nameInAlbanian");

  if (!session) throw new NotFoundError("Session not found.");
  if (session.status === "completed") throw new BadRequestError("Quiz already completed.");
  if (session.status === "expired") throw new BadRequestError("Quiz has expired.");

  await QuizSession.updateOne(
    { _id: session._id },
    { $set: { status: "completed", completedAt: new Date() } }
  );

  const skippedCount =
    session.totalQuestions - session.correctCount - session.incorrectCount;

  const scorePercent = Math.round(
    (session.correctCount / session.totalQuestions) * 100
  );

  // ── attempt map — O(1) lookup ──
  const attemptMap = new Map(
    session.attempts.map((a) => [a.questionId.toString(), a])
  );

  // ── questionId → subjectDoc lookup ──
  const questionSubjectLookup = new Map(
    session.questionSubjectMap.map((q) => [
      q.questionId.toString(),
      q.subjectId,
    ])
  );

  // ── subject-wise breakdown — "Results by subject" ──
  const subjectResultMap = new Map
    <string,
      { subjectId: Types.ObjectId; name: string; correct: number; total: number }
    >();

  for (const q of session.questionSubjectMap) {
    const subjectDoc = q.subjectId as any;
    const key = (subjectDoc._id ?? subjectDoc).toString();
    const subjectName = user.language === 'english' ? (subjectDoc.nameInEnglish || subjectDoc.name) : (subjectDoc.nameInAlbanian || subjectDoc.name) || "";

    if (!subjectResultMap.has(key)) {
      subjectResultMap.set(key, {
        subjectId: subjectDoc._id ?? subjectDoc,
        name: subjectName,
        correct: 0,
        total: 0,
      });
    }

    const attempt = attemptMap.get(q.questionId.toString());
    const entry = subjectResultMap.get(key)!;
    entry.total += 1;
    if (attempt?.isCorrect) entry.correct += 1;
  }

  // ── subject-wise grouped questionGroups — grid-এর জন্য ──
  // Physics: [1,2,3...], Chemistry: [11,12,13...]
  const subjectQuestionMap = new Map
    <string,
      {
        subjectId: Types.ObjectId;
        name: string;
        questions: {
          index: number;
          questionId: Types.ObjectId;
          status: "correct" | "incorrect" | "unanswered";
        }[];
      }
    >();

  session.questionIds.forEach((qId, index) => {
    const attempt = attemptMap.get(qId.toString());
    const subjectDoc = questionSubjectLookup.get(qId.toString()) as any;
    const key = (subjectDoc?._id ?? subjectDoc)?.toString() ?? "unknown";
    const name = user.language === 'english' ? (subjectDoc?.nameInEnglish || subjectDoc?.name) : (subjectDoc?.nameInAlbanian || subjectDoc?.name) || "";

    if (!subjectQuestionMap.has(key)) {
      subjectQuestionMap.set(key, {
        subjectId: subjectDoc?._id ?? subjectDoc,
        name,
        questions: [],
      });
    }

    subjectQuestionMap.get(key)!.questions.push({
      index: index + 1,
      questionId: qId,
      status: !attempt
        ? "unanswered"
        : attempt.isCorrect ? "correct" : "incorrect",
    });
  });

  return {
    sessionId: session._id,
    totalQuestions: session.totalQuestions,
    correctCount: session.correctCount,
    incorrectCount: session.incorrectCount,
    skippedCount,
    scorePercent,
    // subject-wise result — "Results by subject"
    subjectResults: [...subjectResultMap.values()],
    // subject-wise grouped grid
    questionGroups: [...subjectQuestionMap.values()],
  };
};

// get quiz review
const getQuestionReview = async (sessionId: string, userId: Types.ObjectId, index: number) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: userId,
  }).select("status questionIds attempts");

  console.log({ index, sessionId })
  if (!session) throw new NotFoundError("Session not found.");
  if (session.status !== "completed") throw new BadRequestError("Quiz not completed.");

  const questionId = session.questionIds[index - 1];
  if (!questionId) throw new BadRequestError("Invalid index.");

  const question = await Question.findById(questionId)
    .select("questionText questionImageUrl options correctOptionIndex explanation explanationImageUrl passage subject");
  if (!question) throw new NotFoundError("Question not found.");

  const attempt = session.attempts.find(
    (a) => a.questionId.toString() === questionId.toString()
  );

  console.log({ question, attempt })
  const qImg = question.questionImageUrl ?? null;
  const expImg = question.explanationImageUrl ?? null;
  const options = (question.options || []).map((opt: any) => ({
    text: opt.text || "",
    imageUrl: opt.imageUrl ?? null,
    optionImage: opt.imageUrl ?? null,
    optionImageUrl: opt.imageUrl ?? null,
  }));

  return {
    index,
    questionText: question.questionText,
    questionImage: qImg,
    questionImageUrl: qImg,
    imageUrl: qImg,
    options,
    correctOptionIndex: question.correctOptionIndex,
    explanation: question.explanation ?? null,
    explanationImageUrl: expImg,
    explanationImage: expImg,
    selectedOptionIndex: attempt?.selectedOptionIndex ?? null,
    status: !attempt
      ? "unanswered"
      : attempt.isCorrect ? "correct" : "incorrect",
  };
}

// get quiz session status
const getSessionStatus = async (sessionId: string, userId: Types.ObjectId) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: userId,
  }).select("status startedAt durationSeconds currentIndex totalQuestions correctCount incorrectCount attempts questionIds mode");

  if (!session) throw new NotFoundError("Session not found.");

  const isUntimed = session.mode === "untimed" || session.durationSeconds >= 86400;
  const answeredQuestionSet = new Set((session.attempts || []).map((a) => a.questionId.toString()));
  let nextUnansweredIndex = 0;
  if (session.questionIds && session.questionIds.length > 0) {
    for (let i = 0; i < session.questionIds.length; i++) {
      if (!answeredQuestionSet.has(session.questionIds[i].toString())) {
        nextUnansweredIndex = i;
        break;
      }
    }
  }

  return {
    status: session.status,
    remainingSeconds: isUntimed ? 0 : Math.floor(getRemaining(session)),
    currentIndex: session.currentIndex,
    nextUnansweredIndex,
    answeredCount: (session.attempts || []).length,
    totalQuestions: session.totalQuestions,
    correctCount: session.correctCount,
    incorrectCount: session.incorrectCount,
    isUntimed,
    mode: session.mode || (isUntimed ? "untimed" : "timed"),
  };
}

// get quiz map 
const getQuizMap = async (sessionId: string, userId: Types.ObjectId) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: userId,
  })
    .select("status questionIds attempts markedQuestionIds currentIndex totalQuestions questionSubjectMap")
    .populate("questionSubjectMap.subjectId", "name nameInEnglish nameInAlbanian slug");

  if (!session) throw new NotFoundError("Session not found.");
  if (session.status !== "in_progress") throw new BadRequestError("Quiz is not in progress.");

  const answeredMap = new Map(
    session.attempts.map((a) => [a.questionId.toString(), a])
  );
  const markedSet = new Set(
    session.markedQuestionIds.map((id) => id.toString())
  );

  const subjectMap = new Map();
  (session.questionSubjectMap || []).forEach((item: any) => {
    if (item.questionId && item.subjectId) {
      subjectMap.set(item.questionId.toString(), {
        _id: item.subjectId._id,
        name: item.subjectId.name,
        nameInEnglish: item.subjectId.nameInEnglish,
        nameInAlbanian: item.subjectId.nameInAlbanian,
        slug: item.subjectId.slug,
      });
    }
  });

  const questions = session.questionIds.map((qId, index) => {
    const qIdStr = qId.toString();
    const attempt = answeredMap.get(qIdStr);
    const isMarked = markedSet.has(qIdStr);
    const isCurrent = index === session.currentIndex;

    // status priority: current > marked > answered > unanswered
    let status: "current" | "marked" | "answered" | "unanswered";
    if (isCurrent) status = "current";
    else if (isMarked) status = "marked";
    else if (attempt) status = "answered";
    else status = "unanswered";

    const subjectInfo = subjectMap.get(qIdStr) || null;

    return {
      index,
      questionId: qId,
      status,
      selectedOptionIndex: attempt?.selectedOptionIndex ?? null,
      subjectId: subjectInfo?._id || null,
      subjectName: subjectInfo?.name || null,
      subject: subjectInfo,
    };
  });

  return {
    totalQuestions: session.totalQuestions,
    answeredCount: session.attempts.length,
    markedCount: session.markedQuestionIds.length,
    unansweredCount: session.totalQuestions - session.attempts.length,
    questions,
  };
}

// get quiz summary
const getQuizSummary = async (
  sessionId: string,
  userId: Types.ObjectId
) => {
  console.log({ sessionId, userId })
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: userId,
  }).select("status totalQuestions attempts markedQuestionIds");

  if (!session) throw new NotFoundError("Session not found.");
  if (session.status !== "in_progress") throw new BadRequestError("Quiz is not in progress.");

  const answeredCount = session.attempts.length;
  const markedCount = session.markedQuestionIds.length;
  const unansweredCount = session.totalQuestions - answeredCount;

  return {
    totalQuestions: session.totalQuestions,
    answeredCount,
    unansweredCount,
    markedCount,
  };
};

export const quizSessionService = {
  startQuiz,
  completeQuiz,
  getQuestionReview,
  getSessionStatus,
  getYearRange,
  getQuizMap,
  getMandatorySubjects,
  getQuizSummary,
  getOfficialQuizzes,
  getAdditionalQuizzes,
  startFullSimulationQuiz,
};
