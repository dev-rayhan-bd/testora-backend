
import { Types } from "mongoose";
import config from "../../../config";
import { TExamTypes, EXAM_TYPES } from "../../../interfaces";
import { BadRequestError, ForbiddenError, NotFoundError, TooManyRequestsError } from "../../errors/request/apiError";
import withTransaction from "../../../helpers/withTransaction";
import { QuizCreationLock } from "./quizCreationLock.model";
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



const formatSimulationQuizzes = async (quizzes: any[], user: IUser) => {
  const entitlements = await getUserEntitlements(user);

  return Promise.all(
    quizzes.map(async (quiz) => {
      const hasElectives = Boolean(quiz.electiveSubjects && quiz.electiveSubjects.length > 0);
      let effectiveTotal = quiz.totalQuestions || 0;
      let mandatoryQuestionCount = effectiveTotal;
      let electiveQuestionCounts: Array<{ subjectId: Types.ObjectId; questionCount: number }> = [];

      if (hasElectives) {
        const mandatorySubIds = (quiz.mandatorySubjects || []).map((id: any) => id._id || id);
        const electiveSubIds = (quiz.electiveSubjects || []).map((id: any) => id._id || id);

        const [mandatoryCount, electiveAgg] = await Promise.all([
          mandatorySubIds.length > 0
            ? Question.countDocuments({
                testIds: quiz._id,
                subject: { $in: mandatorySubIds },
                status: "published",
                isActive: true,
              })
            : Question.countDocuments({
                testIds: quiz._id,
                isMandatory: true,
                status: "published",
                isActive: true,
              }),
          electiveSubIds.length > 0
            ? Question.aggregate([
                {
                  $match: {
                    testIds: quiz._id,
                    subject: { $in: electiveSubIds },
                    status: "published",
                    isActive: true,
                  },
                },
                { $group: { _id: "$subject", count: { $sum: 1 } } },
              ])
            : [],
        ]);

        const countMap = new Map<string, number>();
        for (const item of electiveAgg as any[]) {
          countMap.set(item._id.toString(), item.count);
        }

        electiveQuestionCounts = electiveSubIds.map((subId: any) => ({
          subjectId: subId,
          questionCount: countMap.get(subId.toString()) ?? 0,
        }));

        mandatoryQuestionCount = mandatoryCount;
        const firstElectiveCount = electiveQuestionCounts[0]?.questionCount ?? 0;
        if (mandatoryCount > 0 || firstElectiveCount > 0) {
          effectiveTotal = mandatoryCount + firstElectiveCount;
        }
      }

      const mandatorySubjectCount = hasElectives
        ? (quiz.mandatorySubjects?.length || 0)
        : ((quiz.subjects as any[])?.length || 0);

      const isEntitled = isUserEntitledToTest(entitlements, quiz);
      const isLock = quiz.access === "free" ? false : !isEntitled;
      const rawDuration = (quiz as any).durationMinutes;
      const durationMinutes =
        rawDuration && Number(rawDuration) > 0
          ? Number(rawDuration)
          : null;

      return {
        _id: quiz._id,
        title: quiz.title,
        year: quiz.year,
        access: quiz.access,
        isLock,
        totalQuestions: effectiveTotal,
        studentTotalQuestions: effectiveTotal,
        rawTotalQuestions: quiz.totalQuestions,
        mandatoryQuestionCount,
        mandatorySubjectCount,
        mandatorySubjectsCount: mandatorySubjectCount,
        electiveSubjectsCount: quiz.electiveSubjects?.length || 0,
        electiveQuestionCounts,
        totalSubjectsCount: hasElectives
          ? (quiz.mandatorySubjects?.length || 0) + 1
          : ((quiz.subjects as any[])?.length || 0),
        hasElectives,
        durationMinutes,
        subjects: quiz.subjects,
        departments: quiz.departments,
      };
    })
  );
};

const getQuizzesByTestType = async (
  user: IUser,
  query: Record<string, unknown>,
  testType: "official" | "additional"
) => {
  const { page, limit } = query;
  const pageNumber = parseInt(page as string) || 1;
  const limitNumber = parseInt(limit as string) || 10;
  const skip = (pageNumber - 1) * limitNumber;

  const currentYear = new Date().getFullYear();
  const testQuery: any = {
    examType: user.plan,
    testType,
    isActive: true,
    status: "published",
    totalQuestions: { $gt: 0 },
    year: { $lte: currentYear, $gte: 2000 },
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
      .select("access title totalQuestions subjects departments mandatorySubjects electiveSubjects year durationMinutes faculty examType")
      .sort({ year: -1, createdAt: -1 })
      .skip(skip)
      .limit(limitNumber)
      .lean(),
    Test.countDocuments(testQuery),
  ]);

  const totalPages = Math.ceil(totalQuizzes / limitNumber);
  const formattedQuizes = await formatSimulationQuizzes(quizzes, user);

  return {
    meta: {
      page: pageNumber,
      limit: limitNumber,
      total: totalQuizzes,
      totalPages,
    },
    data: formattedQuizes,
  };
};

const getOfficialQuizzes = async (user: IUser, query: Record<string, unknown>) => {
  return getQuizzesByTestType(user, query, "official");
};

// get additional quizzes
const getAdditionalQuizzes = async (user: IUser, query: Record<string, unknown>) => {
  return getQuizzesByTestType(user, query, "additional");
};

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

  // Count published active questions per subject for this test
  const subjectCountsAgg = await Question.aggregate([
    {
      $match: {
        testIds: test._id,
        status: "published",
        isActive: true,
      },
    },
    { $group: { _id: "$subject", count: { $sum: 1 } } },
  ]);

  const countMap = new Map<string, number>();
  for (const row of subjectCountsAgg as any[]) {
    if (row._id) countMap.set(row._id.toString(), row.count);
  }

  const mapSubject = (sub: any) => ({
    _id: sub._id,
    name: user.language === 'english' ? (sub.nameInEnglish || sub.name) : (sub.nameInAlbanian || sub.name),
    nameEn: sub.nameInEnglish || sub.name,
    nameSq: sub.nameInAlbanian || sub.name,
    questionCount: countMap.get(sub._id.toString()) ?? 0,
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

// ── Duplicate-creation guard ──
// Layer 1 (same process): share the in-flight promise.
// Layer 2 (all processes): a unique lock document in MongoDB.
const inFlightQuizCreations = new Map<string, Promise<any>>();

const LOCK_HOLD_MS = 30_000; // max time one creation may hold the lock
const RESULT_REUSE_MS = 5_000; // a retry within this window gets the same session
const LOCK_WAIT_MS = 15_000; // max time a duplicate request waits
const LOCK_POLL_MS = 150;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const withDbCreationLock = async <T>(lockKey: string, fn: () => Promise<T>): Promise<T> => {
  const waitUntil = Date.now() + LOCK_WAIT_MS;

  while (Date.now() < waitUntil) {
    let acquired = false;
    try {
      await QuizCreationLock.create({
        key: lockKey,
        result: null,
        expiresAt: new Date(Date.now() + LOCK_HOLD_MS),
      });
      acquired = true;
    } catch (err: any) {
      if (err?.code !== 11000) throw err;
    }

    if (acquired) {
      try {
        const result = await fn();
        await QuizCreationLock.updateOne(
          { key: lockKey },
          { $set: { result, expiresAt: new Date(Date.now() + RESULT_REUSE_MS) } }
        );
        return result;
      } catch (err) {
        await QuizCreationLock.deleteOne({ key: lockKey }).catch(() => undefined);
        throw err;
      }
    }

    // Someone else holds the lock: reuse their result, or wait for it.
    const lock = await QuizCreationLock.findOne({ key: lockKey }).lean();
    if (!lock) continue; // released (creation failed) → try to acquire again
    if (lock.expiresAt.getTime() < Date.now()) {
      // Stale lock (crashed process or expired result) → remove and retry
      await QuizCreationLock.deleteOne({ key: lockKey, expiresAt: lock.expiresAt });
      continue;
    }
    if (lock.result) return lock.result as T;
    await sleep(LOCK_POLL_MS);
  }

  throw new TooManyRequestsError("Quiz creation is already in progress. Please try again.");
};

const withCreationLock = async <T>(lockKey: string, fn: () => Promise<T>): Promise<T> => {
  const existing = inFlightQuizCreations.get(lockKey);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = withDbCreationLock(lockKey, fn).finally(() => {
    inFlightQuizCreations.delete(lockKey);
  });
  inFlightQuizCreations.set(lockKey, promise);
  return promise;
};

// ── Create a new session and delete the replaced one(s) in one transaction ──
// If creation fails, the old session survives; if the delete fails, the new
// session is rolled back, so there are never two sessions left behind.
const createSessionAndReplace = async (
  userId: Types.ObjectId,
  idsToDelete: Types.ObjectId[],
  doc: Record<string, unknown>
) => {
  if (idsToDelete.length === 0) {
    return QuizSession.create(doc);
  }

  try {
    return await withTransaction(async (txn) => {
      const [created] = await QuizSession.create([doc], { session: txn });
      await QuizSession.deleteMany(
        { _id: { $in: idsToDelete }, user: userId },
        { session: txn }
      );
      return created;
    });
  } catch (err: any) {
    // Standalone MongoDB (e.g. local dev) has no transactions: fall back to
    // create-then-delete, and roll back the new session if the delete fails.
    const noTxnSupport =
      err?.code === 20 || /Transaction numbers are only allowed/i.test(err?.message || "");
    if (!noTxnSupport) throw err;

    const created = await QuizSession.create(doc);
    try {
      await QuizSession.deleteMany({ _id: { $in: idsToDelete }, user: userId });
    } catch (deleteErr) {
      await QuizSession.deleteOne({ _id: created._id }).catch(() => undefined);
      throw deleteErr;
    }
    return created;
  }
};

const resolveProgramId = (
  user: IUser,
  examType: string,
  payload?: { programId?: string; departments?: string[]; departmentIds?: string[] }
): string | null => {
  if (examType !== EXAM_TYPES.ENTRANCE_EXAM && examType !== "provime") {
    return null;
  }
  const raw =
    payload?.programId ||
    payload?.departments?.[0] ||
    payload?.departmentIds?.[0] ||
    user.activeProgram ||
    null;
  return raw ? String(raw) : null;
};

const buildContextLimitFilter = (
  userId: Types.ObjectId,
  examType: string,
  programId: string | null
) => {
  const filter: Record<string, any> = {
    user: userId,
    status: QUIZ_STATUS.IN_PROGRESS,
    examType,
  };
  if (
    (examType === EXAM_TYPES.ENTRANCE_EXAM || examType === "provime") &&
    programId
  ) {
    const orClauses: any[] = [{ programId }];
    if (Types.ObjectId.isValid(programId)) {
      orClauses.push({ departmentIds: new Types.ObjectId(programId) });
    }
    filter.$or = orClauses;
  }
  return filter;
};

// start full simulation quiz
const startFullSimulationQuiz = async (user: IUser, testId: string, payload: TFullSimulationPayload) => {
  const lockKey = [
    "sim",
    user._id,
    testId,
    payload.mode || "timed",
    payload.isTimed ?? "",
    payload.programId || user.activeProgram || "",
    [...(payload.subjects || [])].sort().join(","),
    [...(payload.departments || [])].sort().join(","),
    Boolean(payload.restart || payload.forceNew),
    payload.replaceSessionId || "",
  ].join(":");
  return withCreationLock(lockKey, () => startFullSimulationQuizImpl(user, testId, payload));
};

const startFullSimulationQuizImpl = async (user: IUser, testId: string, payload: TFullSimulationPayload) => {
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

  const hasConfiguredDuration = Boolean(
    (test as any).durationMinutes && Number((test as any).durationMinutes) > 0
  );
  // If test has no configured duration, only Untimed mode is permitted (no 1-min fallback).
  // An explicit Timed request for such a test is rejected, never silently turned into
  // Untimed (that used to resume the Untimed attempt instead of starting a Timed one).
  const wantsUntimed = payload.mode === "untimed" || payload.isTimed === false;
  const wantsTimedExplicitly = !wantsUntimed && (payload.isTimed === true || payload.mode === "timed");
  if (wantsTimedExplicitly && !hasConfiguredDuration) {
    throw new BadRequestError("This test has no duration. Only Untimed mode is available.");
  }
  const isUntimed = wantsUntimed || !hasConfiguredDuration;
  const targetMode: "timed" | "untimed" = isUntimed ? "untimed" : "timed";
  const requestedDeptIds = (payload.departments || []).map((id) => new Types.ObjectId(id));
  const activeProgramId = resolveProgramId(user, (test as any).examType || (user.plan as string), payload);
  const isRestart = Boolean(payload.restart || (payload as any).forceNew);

  // ── Check if an unfinished session already exists for this exact test, subject, program & mode ──
  const comboFilter: any = {
    user: user._id,
    testId: test._id,
    status: QUIZ_STATUS.IN_PROGRESS,
    mode: targetMode,
  };
  if (requestedSubjectIds.length > 0) {
    comboFilter.subjectIds = { $all: requestedSubjectIds, $size: requestedSubjectIds.length };
  }
  if (requestedDeptIds.length > 0) {
    comboFilter.departmentIds = { $all: requestedDeptIds, $size: requestedDeptIds.length };
  }
  if (activeProgramId) {
    comboFilter.programId = activeProgramId;
  }

  const existingSameCombo = await QuizSession.findOne(comboFilter).sort({ updatedAt: -1 });
  let sessionToReplaceId: Types.ObjectId | null = null;
  let explicitReplaceId: Types.ObjectId | null = null;

  if (payload.replaceSessionId) {
    if (!Types.ObjectId.isValid(payload.replaceSessionId)) {
      throw new BadRequestError("Invalid replaceSessionId.");
    }
    const replaceDoc = await QuizSession.findOne({
      _id: new Types.ObjectId(payload.replaceSessionId),
      user: user._id,
    }).select("_id");
    if (!replaceDoc) {
      throw new NotFoundError("Session to replace not found.");
    }
    explicitReplaceId = replaceDoc._id as Types.ObjectId;
  }

  if (existingSameCombo) {
    const now = new Date();
    const isUntimedExisting = existingSameCombo.mode === "untimed" || existingSameCombo.durationSeconds >= 86400;
    const expireAt = new Date(existingSameCombo.startedAt).getTime() + existingSameCombo.durationSeconds * 1000;
    const remainingSeconds = isUntimedExisting ? 0 : Math.max(0, Math.floor((expireAt - now.getTime()) / 1000));

    if (!isUntimedExisting && remainingSeconds <= 0) {
      // Auto-complete expired timed session instead of keeping it unfinished
      const stats = computeAttemptStats(existingSameCombo.attempts, existingSameCombo.totalQuestions);
      await QuizSession.updateOne(
        { _id: existingSameCombo._id },
        {
          $set: {
            status: QUIZ_STATUS.COMPLETED,
            completedAt: new Date(expireAt),
            attempts: stats.uniqueAttempts,
            correctCount: stats.correctCount,
            incorrectCount: stats.incorrectCount,
          },
        }
      );
    } else if (!isRestart) {
      // Resume existing unfinished attempt (update lastActivityAt on resume)
      await QuizSession.updateOne(
        { _id: existingSameCombo._id },
        { $set: { lastActivityAt: new Date() } }
      );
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
      // Mark for replacement ONLY after the new clean attempt is created
      sessionToReplaceId = existingSameCombo._id as Types.ObjectId;
    }
  }

  const sessionLimit = config.quiz_session_limit || 20;
  if (!sessionToReplaceId && !explicitReplaceId) {
    const contextFilter = buildContextLimitFilter(
      user._id,
      (test as any).examType || (user.plan as string),
      activeProgramId
    );
    const activeCount = await QuizSession.countDocuments(contextFilter);
    if (activeCount >= sessionLimit) {
      throw new BadRequestError(
        "You already have many active quiz sessions. Please complete or replace one.",
        undefined,
        { limit: sessionLimit }
      );
    }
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
  const durationSeconds = isUntimed
    ? 86400
    : Number((test as any).durationMinutes) * 60;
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

  const idsToDelete: Types.ObjectId[] = [];
  if (sessionToReplaceId) {
    idsToDelete.push(sessionToReplaceId);
  }
  let replacementSkipped = false;
  if (explicitReplaceId) {
    const contextFilter = buildContextLimitFilter(
      user._id,
      ((test as any).examType || user.plan) as string,
      activeProgramId
    );
    const currentActiveCount = await QuizSession.countDocuments(contextFilter);
    if (currentActiveCount >= sessionLimit) {
      idsToDelete.push(explicitReplaceId);
    } else {
      replacementSkipped = true;
    }
  }

  // Create the new attempt and delete the replaced one(s) atomically:
  // if either step fails, nothing changes and the old session survives.
  const session = await createSessionAndReplace(user._id, idsToDelete, {
    user: user._id,
    testId: test._id,
    title: sessionTitle,
    mode: targetMode,
    year: (test as any).year || null,
    examType: ((test as any).examType || user.plan) as TExamTypes,
    subjectIds: requestedSubjectIds,
    ...(requestedDeptIds.length > 0 && { departmentIds: requestedDeptIds }),
    ...(activeProgramId && { programId: activeProgramId }),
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
    lastActivityAt: startedAt,
  });

  return {
    sessionId: (session as any)._id,
    title: sessionTitle,
    totalQuestions,
    durationSeconds,
    remainingSeconds: isUntimed ? 0 : durationSeconds,
    isUntimed,
    mode: targetMode,
    currentIndex: 0,
    currentQuestionId: questionIds[0],
    isRestarted: Boolean(sessionToReplaceId),
    ...(explicitReplaceId ? { replacementSkipped } : {}),
  };
};


// start quiz session
const startQuiz = async (user: IUser, payload: TQuizSessionPayload) => {
  const lockKey = [
    "practice",
    user._id,
    user.plan,
    payload.programId || user.activeProgram || "",
    [...payload.subjectIds].sort().join(","),
    payload.questionCount,
    payload.mode || "untimed",
    payload.isTimed ?? "",
    payload.durationMinutes ?? "",
    payload.year ?? "",
    payload.facultyId || "",
    [...(payload.departmentIds || [])].sort().join(","),
    payload.replaceSessionId || "",
  ].join(":");
  return withCreationLock(lockKey, () => startQuizImpl(user, payload));
};

const startQuizImpl = async (user: IUser, payload: TQuizSessionPayload) => {
  const {
    subjectIds, facultyId,
    departmentIds, questionCount, year, replaceSessionId,
  } = payload;

  const activeProgramId = resolveProgramId(user, user.plan as string, payload);
  let explicitReplaceId: Types.ObjectId | null = null;
  if (replaceSessionId) {
    if (!Types.ObjectId.isValid(replaceSessionId)) {
      throw new BadRequestError("Invalid replaceSessionId.");
    }
    const replaceDoc = await QuizSession.findOne({
      _id: new Types.ObjectId(replaceSessionId),
      user: user._id,
    }).select("_id");
    if (!replaceDoc) {
      throw new NotFoundError("Session to replace not found.");
    }
    explicitReplaceId = replaceDoc._id as Types.ObjectId;
  }

  const sessionLimit = config.quiz_session_limit || 20;
  if (!explicitReplaceId) {
    const contextFilter = buildContextLimitFilter(
      user._id,
      user.plan as string,
      activeProgramId
    );
    const activeCount = await QuizSession.countDocuments(contextFilter);
    if (activeCount >= sessionLimit) {
      throw new BadRequestError(
        "You already have many active quiz sessions. Please complete or replace one.",
        undefined,
        { limit: sessionLimit }
      );
    }
  }

  // ── 5-Tier Entitlement Guard ──
  const entitlements = await getUserEntitlements(user);
  const effectiveDeptIds =
    departmentIds && departmentIds.length > 0
      ? departmentIds
      : activeProgramId && Types.ObjectId.isValid(activeProgramId)
        ? [activeProgramId]
        : [];

  // If provime, verify user is entitled to this program / faculty
  if (user.plan === EXAM_TYPES.ENTRANCE_EXAM || user.plan === "provime" || facultyId || effectiveDeptIds.length > 0) {
    const targetFaculty = facultyId || user.faculty;
    if (targetFaculty || effectiveDeptIds.length > 0) {
      const isEntitledTarget = isUserEntitledToTest(entitlements, {
        access: "premium",
        examType: EXAM_TYPES.ENTRANCE_EXAM,
        faculty: targetFaculty,
        departments: effectiveDeptIds,
      });
      if (entitlements.hasActiveSubscription && !isEntitledTarget) {
        throw new ForbiddenError("Upgrade your plan to access this content.");
      }
    }
  }

  // Check if user has premium access for the selected plan + program
  const isPremium = isUserEntitledToTest(entitlements, {
    access: "premium",
    examType: user.plan as string,
    faculty: facultyId || user.faculty,
    departments: effectiveDeptIds,
  });

  if (year && !isPremium) {
    const freeTestForYear = await Test.findOne({
      examType: user.plan as any,
      year: Number(year),
      access: "free",
      status: "published",
      isActive: true,
    });
    if (!freeTestForYear) {
      throw new ForbiddenError("Upgrade your plan to access this content.");
    }
  }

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

  if (year) baseFilter.year = Number(year);
  if (facultyId) baseFilter.faculty = new Types.ObjectId(facultyId);
  if (departmentIds?.length) {
    baseFilter.departments = {
      $in: departmentIds.map((id: string) => new Types.ObjectId(id)),
    };
  }

  // Enforce Free/Premium based on Test & Program access (questions from tests the student doesn't have access to are excluded)
  const accessFilter: Record<string, unknown> = { ...baseFilter };
  const publishedTests = await Test.find({
    examType: user.plan as TExamTypes,
    status: "published",
    isActive: true,
  })
    .select("_id access examType faculty departments")
    .lean();

  const accessibleTestIds = (publishedTests as any[])
    .filter((t) => isUserEntitledToTest(entitlements, t))
    .map((t) => t._id);

  if (!isPremium || accessibleTestIds.length < publishedTests.length) {
    accessFilter.$or = [
      { testIds: { $in: accessibleTestIds } },
      { testIds: { $size: 0 }, access: "free" },
    ];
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
          ...accessFilter,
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
            ...accessFilter,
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
    if (!isPremium) {
      const subjectObjectIds = subjectIds.map((id: string) => new Types.ObjectId(id));
      const premiumExists = await Question.exists({
        ...baseFilter,
        subject: { $in: subjectObjectIds },
      });
      if (premiumExists) {
        throw new ForbiddenError("Upgrade your plan to access this content.");
      }
    }
    throw new NotFoundError("No questions available for the selected filters.");
  }

  const questionIds = allQuestions.map((q) => q._id);
  const totalQuestions = questionIds.length;
  // Practice defaults to untimed unless explicitly requested as timed.
  // No automatic per-question fallback: Timed requires an explicit duration,
  // otherwise the session is Untimed (same rule as Tests).
  const hasRequestedDuration = Boolean(payload.durationMinutes && Number(payload.durationMinutes) > 0);
  const wantsTimed = payload.isTimed === true || payload.mode === "timed";
  const isUntimed = !(wantsTimed && hasRequestedDuration);
  const durationSeconds = isUntimed ? 86400 : Number(payload.durationMinutes) * 60;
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

  let practiceReplaceIds: Types.ObjectId[] = [];
  let replacementSkipped = false;
  if (explicitReplaceId) {
    const contextFilter = buildContextLimitFilter(
      user._id,
      user.plan as string,
      activeProgramId
    );
    const currentActiveCount = await QuizSession.countDocuments(contextFilter);
    if (currentActiveCount >= sessionLimit) {
      practiceReplaceIds = [explicitReplaceId];
    } else {
      replacementSkipped = true;
    }
  }

  const session = await createSessionAndReplace(user._id, practiceReplaceIds, {
    user: user._id,
    title: subjectTitle || "Subject Practice",
    mode: isUntimed ? "untimed" : "timed",
    examType: user.plan as TExamTypes,
    subjectIds: subjectIds.map((id: string) => new Types.ObjectId(id)),
    ...(facultyId && { faculty: new Types.ObjectId(facultyId) }),
    ...(effectiveDeptIds.length > 0 && { departmentIds: effectiveDeptIds.map((id: string) => new Types.ObjectId(id)) }),
    ...(activeProgramId && { programId: activeProgramId }),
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
    lastActivityAt: startedAt,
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
    ...(explicitReplaceId ? { replacementSkipped } : {}),
  };
};

// submit single answer

const computeAttemptStats = (attempts: any[], totalQuestions: number) => {
  const attemptMap = new Map<string, any>();
  for (const a of attempts || []) {
    if (a?.questionId) {
      attemptMap.set(a.questionId.toString(), a);
    }
  }
  const uniqueAttempts = Array.from(attemptMap.values());
  const correctCount = uniqueAttempts.filter((a) => a.isCorrect).length;
  const incorrectCount = uniqueAttempts.filter((a) => !a.isCorrect).length;
  const answeredCount = uniqueAttempts.length;
  const skippedCount = Math.max(0, totalQuestions - answeredCount);
  return { attemptMap, uniqueAttempts, correctCount, incorrectCount, answeredCount, skippedCount };
};

// complete quiz session
const completeQuiz = async (sessionId: string, user: IUser) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: user._id,
  }).populate("questionSubjectMap.subjectId", "name nameInEnglish nameInAlbanian");

  if (!session) throw new NotFoundError("Session not found.");
  if (session.status === "completed") throw new BadRequestError("Quiz already completed.");
  if (session.status === "expired") throw new BadRequestError("Quiz has expired.");

  const { attemptMap, uniqueAttempts, correctCount, incorrectCount, skippedCount } =
    computeAttemptStats(session.attempts, session.totalQuestions);

  await QuizSession.updateOne(
    { _id: session._id },
    {
      $set: {
        status: "completed",
        completedAt: new Date(),
        attempts: uniqueAttempts,
        correctCount,
        incorrectCount,
      },
    }
  );

  const scorePercent =
    session.totalQuestions > 0
      ? Math.round((correctCount / session.totalQuestions) * 100)
      : 0;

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
      { subjectId: Types.ObjectId; name: string; nameEn: string; nameSq: string; correct: number; total: number }
    >();

  for (const q of session.questionSubjectMap) {
    const subjectDoc = q.subjectId as any;
    const key = (subjectDoc._id ?? subjectDoc).toString();
    const subjectName = user.language === 'english' ? (subjectDoc.nameInEnglish || subjectDoc.name) : (subjectDoc.nameInAlbanian || subjectDoc.name) || "";

    if (!subjectResultMap.has(key)) {
      subjectResultMap.set(key, {
        subjectId: subjectDoc._id ?? subjectDoc,
        name: subjectName,
        nameEn: subjectDoc.nameInEnglish || subjectDoc.name || "",
        nameSq: subjectDoc.nameInAlbanian || subjectDoc.name || "",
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
          questionIndex: number;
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
      index: index + 1, // 1-based question number (display)
      questionIndex: index, // 0-based, use for /quiz/review and the quiz socket
      questionId: qId,
      status: !attempt
        ? "unanswered"
        : attempt.isCorrect ? "correct" : "incorrect",
    });
  });

  return {
    sessionId: session._id,
    totalQuestions: session.totalQuestions,
    correctCount,
    incorrectCount,
    skippedCount,
    scorePercent,
    // subject-wise result — "Results by subject"
    subjectResults: [...subjectResultMap.values()],
    // subject-wise grouped grid
    questionGroups: [...subjectQuestionMap.values()],
  };
};

// get quiz review
const getQuestionReview = async (
  sessionId: string,
  userId: Types.ObjectId,
  index: number,
  userLanguage: string = "albanian"
) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: userId,
  }).select("status questionIds attempts totalQuestions");

  if (!session) throw new NotFoundError("Session not found.");
  if (session.status !== "completed") throw new BadRequestError("Quiz not completed.");

  // `index` is 0-based (0 = first question)
  const questionId = session.questionIds[index];
  if (!questionId) throw new BadRequestError("Invalid index.");

  const question = await Question.findById(questionId)
    .select("questionText questionImageUrl options correctOptionIndex explanation explanationImageUrl passage subject")
    .populate("subject", "name nameInEnglish nameInAlbanian")
    .lean();
  if (!question) throw new NotFoundError("Question not found.");

  const attempt = session.attempts.find(
    (a) => a.questionId.toString() === questionId.toString()
  );

  const qImg = question.questionImageUrl ?? null;
  const expImg = question.explanationImageUrl ?? null;
  const options = (question.options || []).map((opt: any) => ({
    text: opt.text || "",
    imageUrl: opt.imageUrl ?? null,
    optionImage: opt.imageUrl ?? null,
    optionImageUrl: opt.imageUrl ?? null,
  }));

  const subjDoc = (question as any).subject as any;
  const subjectName = subjDoc
    ? (userLanguage === "english"
        ? subjDoc.nameInEnglish || subjDoc.name
        : subjDoc.nameInAlbanian || subjDoc.name)
    : null;

  return {
    index, // 0-based
    questionNumber: index + 1, // 1-based, for display
    totalQuestions: session.totalQuestions,
    questionText: question.questionText,
    questionImage: qImg,
    questionImageUrl: qImg,
    imageUrl: qImg,
    options,
    correctOptionIndex: question.correctOptionIndex,
    explanation: question.explanation ?? null,
    explanationImageUrl: expImg,
    explanationImage: expImg,
    subjectId: subjDoc?._id ?? null,
    subjectName,
    subject: subjDoc
      ? {
          _id: subjDoc._id,
          name: subjectName,
          nameEn: subjDoc.nameInEnglish || subjDoc.name,
          nameSq: subjDoc.nameInAlbanian || subjDoc.name,
        }
      : null,
    selectedOptionIndex: attempt?.selectedOptionIndex ?? null,
    status: !attempt
      ? "unanswered"
      : attempt.isCorrect ? "correct" : "incorrect",
  };
};

// get quiz session status
const getSessionStatus = async (sessionId: string, userId: Types.ObjectId) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: userId,
  }).select("status startedAt durationSeconds currentIndex totalQuestions correctCount incorrectCount attempts questionIds mode");

  if (!session) throw new NotFoundError("Session not found.");

  const isUntimed = session.mode === "untimed" || session.durationSeconds >= 86400;
  const remainingSeconds = isUntimed ? 0 : Math.floor(getRemaining(session));
  const { attemptMap, uniqueAttempts, correctCount, incorrectCount, answeredCount } =
    computeAttemptStats(session.attempts, session.totalQuestions);

  let currentStatus = session.status;
  if (session.status === QUIZ_STATUS.IN_PROGRESS && !isUntimed && remainingSeconds <= 0) {
    const expireAt = new Date(new Date(session.startedAt).getTime() + session.durationSeconds * 1000);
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
    currentStatus = QUIZ_STATUS.COMPLETED;
  }

  let nextUnansweredIndex = 0;
  if (session.questionIds && session.questionIds.length > 0) {
    for (let i = 0; i < session.questionIds.length; i++) {
      if (!attemptMap.has(session.questionIds[i].toString())) {
        nextUnansweredIndex = i;
        break;
      }
    }
  }

  return {
    status: currentStatus,
    remainingSeconds,
    currentIndex: session.currentIndex,
    nextUnansweredIndex,
    answeredCount,
    totalQuestions: session.totalQuestions,
    correctCount,
    incorrectCount,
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
    .select("status mode durationSeconds startedAt questionIds attempts markedQuestionIds currentIndex totalQuestions questionSubjectMap")
    .populate("questionSubjectMap.subjectId", "name nameInEnglish nameInAlbanian slug");

  if (!session) throw new NotFoundError("Session not found.");

  const isUntimed = session.mode === "untimed" || session.durationSeconds >= 86400;
  if (session.status === QUIZ_STATUS.IN_PROGRESS && !isUntimed && getRemaining(session) <= 0) {
    const expireAt = new Date(new Date(session.startedAt).getTime() + session.durationSeconds * 1000);
    const stats = computeAttemptStats(session.attempts, session.totalQuestions);
    await QuizSession.updateOne(
      { _id: session._id, status: QUIZ_STATUS.IN_PROGRESS },
      {
        $set: {
          status: QUIZ_STATUS.COMPLETED,
          completedAt: expireAt,
          attempts: stats.uniqueAttempts,
          correctCount: stats.correctCount,
          incorrectCount: stats.incorrectCount,
        },
      }
    );
    return {
      sessionId: session._id,
      status: QUIZ_STATUS.COMPLETED,
      isCompleted: true,
      totalQuestions: session.totalQuestions,
      answeredCount: stats.answeredCount,
      markedCount: session.markedQuestionIds.length,
      unansweredCount: stats.skippedCount,
      questions: [],
    };
  }

  if (session.status !== QUIZ_STATUS.IN_PROGRESS) {
    const stats = computeAttemptStats(session.attempts, session.totalQuestions);
    return {
      sessionId: session._id,
      status: QUIZ_STATUS.COMPLETED,
      isCompleted: true,
      totalQuestions: session.totalQuestions,
      answeredCount: stats.answeredCount,
      markedCount: session.markedQuestionIds.length,
      unansweredCount: stats.skippedCount,
      questions: [],
    };
  }

  const { attemptMap: answeredMap, answeredCount, skippedCount: unansweredCount } =
    computeAttemptStats(session.attempts, session.totalQuestions);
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
    answeredCount,
    markedCount: session.markedQuestionIds.length,
    unansweredCount,
    questions,
  };
}

// get quiz summary
const getQuizSummary = async (
  sessionId: string,
  userId: Types.ObjectId
) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: userId,
  }).select("status mode durationSeconds startedAt totalQuestions attempts markedQuestionIds");

  if (!session) throw new NotFoundError("Session not found.");

  const isUntimed = session.mode === "untimed" || session.durationSeconds >= 86400;
  if (session.status === QUIZ_STATUS.IN_PROGRESS && !isUntimed && getRemaining(session) <= 0) {
    const expireAt = new Date(new Date(session.startedAt).getTime() + session.durationSeconds * 1000);
    const stats = computeAttemptStats(session.attempts, session.totalQuestions);
    await QuizSession.updateOne(
      { _id: session._id, status: QUIZ_STATUS.IN_PROGRESS },
      {
        $set: {
          status: QUIZ_STATUS.COMPLETED,
          completedAt: expireAt,
          attempts: stats.uniqueAttempts,
          correctCount: stats.correctCount,
          incorrectCount: stats.incorrectCount,
        },
      }
    );
    return {
      sessionId: session._id,
      status: QUIZ_STATUS.COMPLETED,
      isCompleted: true,
      totalQuestions: session.totalQuestions,
      answeredCount: stats.answeredCount,
      unansweredCount: stats.skippedCount,
      markedCount: session.markedQuestionIds.length,
    };
  }

  if (session.status !== QUIZ_STATUS.IN_PROGRESS) {
    const stats = computeAttemptStats(session.attempts, session.totalQuestions);
    return {
      sessionId: session._id,
      status: QUIZ_STATUS.COMPLETED,
      isCompleted: true,
      totalQuestions: session.totalQuestions,
      answeredCount: stats.answeredCount,
      unansweredCount: stats.skippedCount,
      markedCount: session.markedQuestionIds.length,
    };
  }

  const { answeredCount, skippedCount: unansweredCount } =
    computeAttemptStats(session.attempts, session.totalQuestions);
  const markedCount = session.markedQuestionIds.length;

  return {
    totalQuestions: session.totalQuestions,
    answeredCount,
    unansweredCount,
    markedCount,
  };
};

// delete unfinished quiz session (DELETE /quiz/session/:sessionId)
const deleteQuizSession = async (sessionId: string, userId: Types.ObjectId) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: userId,
  }).select("status");

  if (!session) throw new NotFoundError("Session not found.");
  if (session.status === "completed") {
    throw new BadRequestError("Completed quiz sessions cannot be deleted.");
  }

  await QuizSession.deleteOne({ _id: session._id, user: userId });
  return { sessionId };
};

// get completed quiz result (GET /quiz/result/:sessionId)
const getQuizResult = async (sessionId: string, user: IUser) => {
  const session = await QuizSession.findOne({
    _id: new Types.ObjectId(sessionId),
    user: user._id,
  }).populate("questionSubjectMap.subjectId", "name nameInEnglish nameInAlbanian");

  if (!session) throw new NotFoundError("Session not found.");
  if (session.status !== "completed") {
    throw new BadRequestError("Quiz is not completed yet.");
  }

  const { attemptMap, correctCount, incorrectCount, skippedCount } =
    computeAttemptStats(session.attempts, session.totalQuestions);

  const scorePercent =
    session.totalQuestions > 0
      ? Math.round((correctCount / session.totalQuestions) * 100)
      : 0;

  const questionSubjectLookup = new Map(
    session.questionSubjectMap.map((q) => [
      q.questionId.toString(),
      q.subjectId,
    ])
  );

  const subjectResultMap = new Map<
    string,
    { subjectId: Types.ObjectId; name: string; nameEn: string; nameSq: string; correct: number; total: number }
  >();

  for (const q of session.questionSubjectMap) {
    const subjectDoc = q.subjectId as any;
    const key = (subjectDoc?._id ?? subjectDoc)?.toString() ?? "unknown";
    const subjectName =
      user.language === "english"
        ? subjectDoc?.nameInEnglish || subjectDoc?.name
        : subjectDoc?.nameInAlbanian || subjectDoc?.name || "";

    if (!subjectResultMap.has(key)) {
      subjectResultMap.set(key, {
        subjectId: subjectDoc?._id ?? subjectDoc,
        name: subjectName,
        nameEn: subjectDoc?.nameInEnglish || subjectDoc?.name || "",
        nameSq: subjectDoc?.nameInAlbanian || subjectDoc?.name || "",
        correct: 0,
        total: 0,
      });
    }

    const attempt = attemptMap.get(q.questionId.toString());
    const entry = subjectResultMap.get(key)!;
    entry.total += 1;
    if (attempt?.isCorrect) entry.correct += 1;
  }

  const subjectQuestionMap = new Map<
    string,
    {
      subjectId: Types.ObjectId;
      name: string;
      questions: {
        index: number;
        questionIndex: number;
        questionId: Types.ObjectId;
        status: "correct" | "incorrect" | "unanswered";
      }[];
    }
  >();

  session.questionIds.forEach((qId, index) => {
    const attempt = attemptMap.get(qId.toString());
    const subjectDoc = questionSubjectLookup.get(qId.toString()) as any;
    const key = (subjectDoc?._id ?? subjectDoc)?.toString() ?? "unknown";
    const name =
      user.language === "english"
        ? subjectDoc?.nameInEnglish || subjectDoc?.name
        : subjectDoc?.nameInAlbanian || subjectDoc?.name || "";

    if (!subjectQuestionMap.has(key)) {
      subjectQuestionMap.set(key, {
        subjectId: subjectDoc?._id ?? subjectDoc,
        name,
        questions: [],
      });
    }

    subjectQuestionMap.get(key)!.questions.push({
      index: index + 1, // 1-based question number (display)
      questionIndex: index, // 0-based, use for /quiz/review and the quiz socket
      questionId: qId,
      status: !attempt
        ? "unanswered"
        : attempt.isCorrect
        ? "correct"
        : "incorrect",
    });
  });

  return {
    sessionId: session._id,
    title: session.title || null,
    examType: session.examType,
    mode: session.mode || "timed",
    completedAt: session.completedAt || null,
    totalQuestions: session.totalQuestions,
    correctCount,
    incorrectCount,
    skippedCount,
    scorePercent,
    subjectResults: [...subjectResultMap.values()],
    questionGroups: [...subjectQuestionMap.values()],
  };
};

// get practice availability (GET /quiz/practice-availability)
const getPracticeAvailability = async (
  user: IUser,
  query: Record<string, unknown>
) => {
  const examType = (query.examType as string) || (user.plan as string) || EXAM_TYPES.MATURA;
  const currentYear = new Date().getFullYear();

  const selectedProgramId =
    (query.programId as string) ||
    (query.departmentId as string) ||
    (typeof query.departments === "string" ? query.departments : undefined) ||
    (examType === EXAM_TYPES.ENTRANCE_EXAM ? user.activeProgram || undefined : undefined);

  const deptParam = query.departmentIds || query.departmentId || query.departments || query.programId || (examType === EXAM_TYPES.ENTRANCE_EXAM ? user.activeProgram : undefined);
  const deptList = deptParam ? (Array.isArray(deptParam) ? deptParam : [deptParam]) : [];
  const validDeptIds = deptList
    .filter((d): d is string => typeof d === "string" && Types.ObjectId.isValid(d))
    .map((d) => new Types.ObjectId(d));

  const entitlements = await getUserEntitlements(user);
  const isPremium = isUserEntitledToTest(entitlements, {
    access: "premium",
    examType,
    faculty: (query.facultyId as string) || (user.faculty as string),
    departments: validDeptIds,
  });

  const matchQuery: Record<string, unknown> = {
    examType,
    status: "published",
    isActive: true,
    year: { $lte: currentYear, $gte: 2000 },
  };

  if (examType === EXAM_TYPES.ENTRANCE_EXAM) {
    // A selected program already determines its faculty: never combine it with the
    // user's saved faculty (that returned 0 questions for a program of another faculty).
    const facultyParam =
      (query.facultyId as string) || (validDeptIds.length === 0 ? (user.faculty as string) : undefined);
    if (facultyParam) {
      if (Types.ObjectId.isValid(facultyParam)) {
        matchQuery.faculty = new Types.ObjectId(facultyParam);
      } else {
        const facDoc = await Faculty.findOne({
          name: { $regex: new RegExp(`^${facultyParam}$`, "i") },
          isActive: true,
        })
          .select("_id")
          .lean();
        if (facDoc) matchQuery.faculty = facDoc._id;
      }
    }

    if (validDeptIds.length > 0) {
      matchQuery.departments = { $in: validDeptIds };
    }
  }

  const publishedTests = await Test.find({
    examType: examType as TExamTypes,
    status: "published",
    isActive: true,
  })
    .select("_id access examType faculty departments")
    .lean();

  const accessibleTestIds = (publishedTests as any[])
    .filter((t) => isUserEntitledToTest(entitlements, t))
    .map((t) => t._id);

  const agg = await Question.aggregate([
    { $match: matchQuery },
    {
      $group: {
        _id: { subject: "$subject", year: "$year" },
        totalCount: { $sum: 1 },
        accessibleCount: {
          $sum: {
            $cond: [
              {
                $or: [
                  {
                    $gt: [
                      {
                        $size: {
                          $setIntersection: [
                            { $ifNull: ["$testIds", []] },
                            accessibleTestIds,
                          ],
                        },
                      },
                      0,
                    ],
                  },
                  {
                    $and: [
                      { $eq: [{ $size: { $ifNull: ["$testIds", []] } }, 0] },
                      isPremium ? { $literal: true } : { $eq: ["$access", "free"] },
                    ],
                  },
                ],
              },
              1,
              0,
            ],
          },
        },
      },
    },
  ]);

  const subjectIds = [
    ...new Set(
      agg
        .map((r: any) => r._id?.subject?.toString())
        .filter(Boolean)
    ),
  ];

  const subjectDocs = await Subject.find({
    _id: { $in: subjectIds },
    isActive: true,
  })
    .select("_id name nameInEnglish nameInAlbanian slug")
    .lean();

  const subjectMap = new Map<string, any>();
  for (const s of subjectDocs as any[]) {
    subjectMap.set(s._id.toString(), s);
  }

  const yearsSet = new Set<number>();
  const subjectAvailabilityMap = new Map<
    string,
    {
      subjectId: Types.ObjectId;
      name: string;
      nameEn?: string;
      nameSq?: string;
      slug: string;
      totalCount: number;
      freeCount: number;
      availableCount: number;
      years: number[];
      byYear: Record<string, { totalCount: number; freeCount: number; availableCount: number }>;
    }
  >();

  for (const row of agg as any[]) {
    const subjIdStr = row._id?.subject?.toString();
    const yr = Number(row._id?.year);
    if (!subjIdStr || !yr) continue;

    const subjDoc = subjectMap.get(subjIdStr);
    if (!subjDoc) continue;

    yearsSet.add(yr);

    if (!subjectAvailabilityMap.has(subjIdStr)) {
      const name =
        user.language === "english"
          ? subjDoc.nameInEnglish || subjDoc.name
          : subjDoc.nameInAlbanian || subjDoc.name;
      subjectAvailabilityMap.set(subjIdStr, {
        subjectId: subjDoc._id,
        name,
        nameEn: subjDoc.nameInEnglish || subjDoc.name,
        nameSq: subjDoc.nameInAlbanian || subjDoc.name,
        slug: subjDoc.slug,
        totalCount: 0,
        freeCount: 0,
        availableCount: 0,
        years: [],
        byYear: {},
      });
    }

    const entry = subjectAvailabilityMap.get(subjIdStr)!;
    const totalCount = row.totalCount || 0;
    const accessibleCount = row.accessibleCount || 0;

    entry.totalCount += totalCount;
    entry.freeCount += accessibleCount;
    entry.availableCount += accessibleCount;
    if (!entry.years.includes(yr)) entry.years.push(yr);
    entry.byYear[String(yr)] = {
      totalCount,
      freeCount: accessibleCount,
      availableCount: accessibleCount,
    };
  }

  for (const entry of subjectAvailabilityMap.values()) {
    entry.years.sort((a, b) => b - a);
  }

  const years = Array.from(yearsSet).sort((a, b) => b - a);
  const subjects = Array.from(subjectAvailabilityMap.values())
    .filter((s) => s.totalCount > 0)
    .map((s) => ({
      ...s,
      accessibleCount: s.availableCount,
    }));

  return {
    examType,
    programId: selectedProgramId || null,
    isPremium,
    years,
    subjects,
  };
};

export const quizSessionService = {
  startQuiz,
  completeQuiz,
  deleteQuizSession,
  getQuizResult,
  getPracticeAvailability,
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
