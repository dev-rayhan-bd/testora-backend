import { Types } from "mongoose";
import config from "../../../config";
import { QUIZ_STATUS } from "../quiz-session/quiz.session.constant";
import { QuizSession } from "../quiz-session/quiz.session.model";
import { IUser } from "../user/user.interface";
import Question from "../question/question.model";
import Test from "../test/test.model";
import Subject from "../subject/subject.model";
import { EXAM_TYPES, TExamTypes } from "../../../interfaces";

const getUniqueAttempts = (attempts: any[] = []) => {
    const map = new Map<string, any>();
    for (const a of attempts) {
        if (a?.questionId) map.set(a.questionId.toString(), a);
    }
    return Array.from(map.values());
};

const FEEDBACK_MESSAGES = {
    en: {
        excellent: "Excellent preparation! Keep maintaining this consistency to achieve top scores.",
        good: "You are making good progress. Focus more on weak subjects to improve your score.",
        steady: "Steady progress. Increase daily practice and review difficult topics.",
        keepGoing: "Keep practicing daily to build your confidence and readiness.",
        start: "Start practicing quizzes to calculate your exam readiness score.",
    },
    sq: {
        excellent: "Përgatitje e shkëlqyer! Vazhdoni me këtë ritëm për të arritur rezultate maksimale.",
        good: "Po bëni progres të mirë. Fokusohuni më shumë te lëndët e dobëta për të përmirësuar rezultatin.",
        steady: "Progres i qëndrueshëm. Rritni praktikën ditore dhe përsëritni temat e vështira.",
        keepGoing: "Vazhdoni të praktikoni çdo ditë për të rritur besimin dhe gatishmërinë tuaj.",
        start: "Filloni të praktikoni kuize për të llogaritur gatishmërinë tuaj për provim.",
    },
};

const buildProgramFilter = (
    selectedCategory: string | undefined,
    query: Record<string, unknown>,
    user: IUser
): Record<string, unknown> | null => {
    const isEntrance =
        selectedCategory === EXAM_TYPES.ENTRANCE_EXAM ||
        selectedCategory === "provime";
    const rawProgram =
        (query.programId as string) ||
        (query.program as string) ||
        (query.departmentId as string) ||
        (isEntrance ? user.activeProgram || undefined : undefined);

    if (!isEntrance || !rawProgram) {
        return null;
    }

    const orClauses: any[] = [{ programId: String(rawProgram) }];
    if (Types.ObjectId.isValid(String(rawProgram))) {
        orClauses.push({ departmentIds: new Types.ObjectId(String(rawProgram)) });
    }
    return { $or: orClauses };
};

const getExamReadiness = async (user: IUser, query: Record<string, unknown> = {}) => {
    const now = new Date();
    const sevenDaysAgo = new Date(now);
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const thirtyDaysAgo = new Date(now);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 29);
    thirtyDaysAgo.setHours(0, 0, 0, 0);

    const selectedCategory =
        (query.category as string) ||
        (query.examType as string) ||
        (user.plan as string);

    const sessionFilter: Record<string, unknown> = {
        user: user._id,
        status: QUIZ_STATUS.COMPLETED,
    };
    if (selectedCategory) {
        sessionFilter.examType = selectedCategory as TExamTypes;
    }
    const programMatch = buildProgramFilter(selectedCategory, query, user);
    if (programMatch) {
        Object.assign(sessionFilter, programMatch);
    }

    // Fetch ALL completed sessions chronologically (oldest -> newest) for cumulative & 30-day calculations
    const completedSessions = await QuizSession.find(sessionFilter)
        .select("correctCount totalQuestions completedAt startedAt durationSeconds testId attempts questionIds questionSubjectMap")
        .sort({ completedAt: 1 })
        .lean();

    const recent30Sessions = (completedSessions as any[]).filter(
        (s) => s.completedAt && new Date(s.completedAt) >= thirtyDaysAgo
    );

    // 1. Cumulative All-Time Unique Questions & Latest Result (Section 15.A.4 & 15.A.5)
    const latestQuestionMap = new Map<
        string,
        { subjectId: string; status: "correct" | "incorrect" | "unanswered" }
    >();

    // 2. Rolling 30-Day Totals (Section 15.A.6 & 15.A.7)
    let questionsPracticed30 = 0;
    let correctAnswers30 = 0;
    let studyTimeSeconds30 = 0;
    const subject30Map: Record<string, { correct: number; total: number; practiced: number }> = {};

    for (const s of completedSessions as any[]) {
        const uniqueAttempts = getUniqueAttempts(s.attempts || []);
        const attemptByQ = new Map<string, any>();
        const qToSub = new Map<string, string>();

        for (const m of s.questionSubjectMap || []) {
            if (m?.questionId && m?.subjectId) {
                qToSub.set(m.questionId.toString(), m.subjectId.toString());
            }
        }
        for (const a of uniqueAttempts) {
            if (a?.questionId) {
                const qIdStr = a.questionId.toString();
                attemptByQ.set(qIdStr, a);
                if (a.subjectId && !qToSub.has(qIdStr)) {
                    qToSub.set(qIdStr, a.subjectId.toString());
                }
            }
        }

        const qList: string[] = (s.questionIds || []).map((id: any) => id.toString());
        if (qList.length > 0) {
            for (const qIdStr of qList) {
                const att = attemptByQ.get(qIdStr);
                const subId = att?.subjectId?.toString() || qToSub.get(qIdStr) || "";
                if (!subId) continue;
                const status: "correct" | "incorrect" | "unanswered" = att
                    ? att.isCorrect
                        ? "correct"
                        : "incorrect"
                    : "unanswered";
                latestQuestionMap.set(qIdStr, { subjectId: subId, status });
            }
        } else {
            for (const att of uniqueAttempts) {
                if (att?.questionId && att?.subjectId) {
                    latestQuestionMap.set(att.questionId.toString(), {
                        subjectId: att.subjectId.toString(),
                        status: att.isCorrect ? "correct" : "incorrect",
                    });
                }
            }
        }

        // Rolling 30-day aggregation
        if (s.completedAt && new Date(s.completedAt) >= thirtyDaysAgo) {
            const answered = uniqueAttempts.length;
            const correct = uniqueAttempts.filter((a: any) => a.isCorrect).length;
            questionsPracticed30 += answered;
            correctAnswers30 += Math.min(correct, answered);

            if (s.completedAt && s.startedAt) {
                const timeDiff = Math.max(0, Math.floor((new Date(s.completedAt).getTime() - new Date(s.startedAt).getTime()) / 1000));
                studyTimeSeconds30 += (s.durationSeconds && s.durationSeconds < 86400) ? Math.min(timeDiff, s.durationSeconds) : timeDiff;
            } else if (s.durationSeconds && s.durationSeconds < 86400) {
                studyTimeSeconds30 += s.durationSeconds;
            }

            if (qList.length > 0) {
                for (const qIdStr of qList) {
                    const att = attemptByQ.get(qIdStr);
                    const subId = att?.subjectId?.toString() || qToSub.get(qIdStr) || "";
                    if (!subId) continue;
                    if (!subject30Map[subId]) {
                        subject30Map[subId] = { correct: 0, total: 0, practiced: 0 };
                    }
                    subject30Map[subId].total += 1;
                    if (att) {
                        subject30Map[subId].practiced += 1;
                        if (att.isCorrect) subject30Map[subId].correct += 1;
                    }
                }
            } else {
                for (const att of uniqueAttempts) {
                    const subId = att.subjectId?.toString();
                    if (!subId) continue;
                    if (!subject30Map[subId]) {
                        subject30Map[subId] = { correct: 0, total: 0, practiced: 0 };
                    }
                    subject30Map[subId].total += 1;
                    subject30Map[subId].practiced += 1;
                    if (att.isCorrect) subject30Map[subId].correct += 1;
                }
            }
        }
    }
    correctAnswers30 = Math.min(correctAnswers30, questionsPracticed30);

    // Aggregate cumulative unique questions per subject
    const cumulativeSubjectMap: Record<string, { uniqueQuestions: number; latestCorrect: number }> = {};
    for (const entry of latestQuestionMap.values()) {
        if (!cumulativeSubjectMap[entry.subjectId]) {
            cumulativeSubjectMap[entry.subjectId] = { uniqueQuestions: 0, latestCorrect: 0 };
        }
        cumulativeSubjectMap[entry.subjectId].uniqueQuestions += 1;
        if (entry.status === "correct") {
            cumulativeSubjectMap[entry.subjectId].latestCorrect += 1;
        }
    }

    const hours = Math.floor(studyTimeSeconds30 / 3600);
    const minutes = Math.floor((studyTimeSeconds30 % 3600) / 60);
    const studyTimeFormatted = `${hours}h ${minutes}m`;
    const mockTestsCompleted = (recent30Sessions as any[]).filter((s) => Boolean(s.testId)).length;

    let subjects = await Subject.find({
        examType: (selectedCategory || user.plan) as TExamTypes,
        $or: [{ isActive: true }, { isActive: { $exists: false } }],
    })
        .select("_id name nameInEnglish nameInAlbanian slug isMandatory")
        .lean();

    if (subjects.length === 0) {
        subjects = await Subject.find({
            examType: (selectedCategory || user.plan) as TExamTypes,
        })
            .select("_id name nameInEnglish nameInAlbanian slug isMandatory")
            .lean();
    }

    const selectedElectiveId =
        (query.electiveSubjectId as string) ||
        (user.electiveSubject ? user.electiveSubject.toString() : null);

    const T_THRESHOLD = 25;
    const isMatura = (selectedCategory || user.plan) === EXAM_TYPES.MATURA;

    const isMandatoryMaturaSubject = (sub: any): boolean => {
        if (sub.isMandatory === true) return true;
        const n = `${sub.name || ""} ${sub.nameInEnglish || ""} ${sub.nameInAlbanian || ""} ${sub.slug || ""}`.toLowerCase();
        return (
            n.includes("albanian") ||
            n.includes("shqip") ||
            n.includes("english") ||
            n.includes("anglisht") ||
            n.includes("anglez") ||
            n.includes("math") ||
            n.includes("matematik")
        );
    };

    const subjectPerformance = (subjects as any[]).map((sub) => {
        const subId = sub._id.toString();
        const cum = cumulativeSubjectMap[subId] || { uniqueQuestions: 0, latestCorrect: 0 };
        const s30 = subject30Map[subId] || { correct: 0, total: 0, practiced: 0 };

        const overallPreparation =
            Math.round((cum.latestCorrect / Math.max(cum.uniqueQuestions, T_THRESHOLD)) * 1000) / 10;
        const contribution = (cum.latestCorrect / Math.max(cum.uniqueQuestions, T_THRESHOLD)) * 25;
        const recentPerfPercent =
            s30.total > 0 ? Math.round((s30.correct / s30.total) * 1000) / 10 : null;

        const nameEn = sub.nameInEnglish || sub.name;
        const nameSq = sub.nameInAlbanian || sub.name;
        const name = user.language === "english" ? nameEn : nameSq;
        const isMandatory = isMatura ? isMandatoryMaturaSubject(sub) : true;
        const isSelectedElective = Boolean(selectedElectiveId && subId === selectedElectiveId);

        return {
            subjectId: subId,
            name,
            nameEn,
            nameSq,
            isMandatory,
            isSelectedElective,
            uniqueQuestions: cum.uniqueQuestions,
            latestCorrect: cum.latestCorrect,
            overallPreparation,
            contribution: Math.round(contribution * 100) / 100,
            recentPerformancePercent: recentPerfPercent,
            practiced: s30.practiced,
            correct: Math.min(s30.correct, s30.total),
            total30: s30.total,
            percent: Math.round(overallPreparation),
        };
    });

    // Calculate Exam Readiness & Recent Performance
    let readinessExact = 0;
    let recentCorrectRelevant = 0;
    let recentTotalRelevant = 0;

    if (isMatura) {
        const mandatoryList = subjectPerformance.filter((s) => s.isMandatory).slice(0, 3);
        const electiveObj = selectedElectiveId
            ? subjectPerformance.find((s) => s.subjectId === selectedElectiveId && !s.isMandatory)
            : undefined;
        const activeSubjects = electiveObj ? [...mandatoryList, electiveObj] : mandatoryList;

        readinessExact = activeSubjects.reduce((acc, s) => acc + s.contribution, 0);
        for (const s of activeSubjects) {
            recentCorrectRelevant += s.correct;
            recentTotalRelevant += s.total30;
        }
    } else {
        const activeWithData = subjectPerformance.filter((s) => s.uniqueQuestions > 0);
        if (activeWithData.length > 0) {
            const totalQ = activeWithData.reduce((acc, s) => acc + Math.max(s.uniqueQuestions, T_THRESHOLD), 0);
            const totalC = activeWithData.reduce((acc, s) => acc + s.latestCorrect, 0);
            readinessExact = totalQ > 0 ? (totalC / totalQ) * 100 : 0;
        }
        for (const s of subjectPerformance) {
            recentCorrectRelevant += s.correct;
            recentTotalRelevant += s.total30;
        }
    }

    const readinessPercent = Math.round(readinessExact);
    const examReadinessPercent = Math.round(readinessExact * 10) / 10;
    const recentPerformancePercent =
        recentTotalRelevant > 0
            ? Math.round((recentCorrectRelevant / recentTotalRelevant) * 1000) / 10
            : null;

    // 3. Localized feedback message
    const isSq = user.language === "albanian";
    const msgs = isSq ? FEEDBACK_MESSAGES.sq : FEEDBACK_MESSAGES.en;
    let feedbackMessage = msgs.start;
    if (readinessPercent >= 80) feedbackMessage = msgs.excellent;
    else if (readinessPercent >= 60) feedbackMessage = msgs.good;
    else if (readinessPercent >= 40) feedbackMessage = msgs.steady;
    else if (readinessPercent > 0) feedbackMessage = msgs.keepGoing;

    // 5. Recent progress (last 7 days) — counted from answered questions
    const dayLabels = ["S", "M", "T", "W", "T", "F", "S"];
    const recentProgress = [];
    const today = new Date();
    for (let i = 6; i >= 0; i--) {
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        const dateStr = d.toISOString().split("T")[0];
        const dayLabel = dayLabels[d.getDay()];

        const daySessions = (completedSessions as any[]).filter((s) => {
            if (!s.completedAt) return false;
            return new Date(s.completedAt).toISOString().split("T")[0] === dateStr;
        });

        let dayQuestions = 0;
        let dayCorrect = 0;
        for (const ds of daySessions) {
            const uniqueAtt = getUniqueAttempts(ds.attempts || []);
            dayQuestions += uniqueAtt.length;
            dayCorrect += uniqueAtt.filter((a: any) => a.isCorrect).length;
        }
        dayCorrect = Math.min(dayCorrect, dayQuestions);
        const scorePercent = dayQuestions > 0 ? Math.round((dayCorrect / dayQuestions) * 100) : 0;

        recentProgress.push({
            day: dayLabel,
            date: dateStr,
            scorePercent,
            questionsCount: dayQuestions,
        });
    }

    return {
        category: selectedCategory || null,
        electiveSubjectId: selectedElectiveId,
        readinessPercent,
        examReadinessPercent,
        recentPerformance: {
            percent: recentPerformancePercent,
            correct: recentCorrectRelevant,
            total: recentTotalRelevant,
            period: "last 30 days",
        },
        feedbackMessage,
        stats: {
            questionsPracticed: questionsPracticed30,
            correctAnswers: correctAnswers30,
            studyTimeSeconds: studyTimeSeconds30,
            studyTimeFormatted,
            mockTestsCompleted,
        },
        subjectPerformance,
        recentProgress,
        isCalculated: latestQuestionMap.size > 0,
        totalQuizzes: completedSessions.length,
        basedOn: "all time",
    };
};


const getSubscription = async (user: IUser) => {
    //   const now          = new Date();
    //   const subscription = await Subscription.findOne({
    //     user:    user._id,
    //     status:  "active",
    //     endDate: { $gt: now },
    //   }).select("plan startDate endDate status");

    //   if (!subscription) {
    //     return {
    //       isActive:  false,
    //       plan:      null,
    //       daysLeft:  0,
    //       startDate: null,
    //       endDate:   null,
    //     };
    //   }
    //   let daysLeft = 0
    //   if(subscription.expiryDate) {
    //   daysLeft = Math.ceil(
    //     (subscription.expiryDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
    //   );
    // }

    return {
        plan: user.plan,
        faculty: user.faculty ? user.faculty : null,
        // daysLeft,
        // startDate: subscription.activatedAt,
        // endDate:   subscription.expiryDate,
    };
};


const getWeakTopics = async (user: IUser, query: Record<string, unknown> = {}) => {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const selectedCategory = (query.category as string) || (query.examType as string) || (user.plan as string);
    const programMatch = buildProgramFilter(selectedCategory, query, user);

    const result = await QuizSession.aggregate([
        {
            $match: {
                user: user._id,
                examType: selectedCategory,
                status: QUIZ_STATUS.COMPLETED,
                completedAt: { $gte: sevenDaysAgo },
                ...(programMatch || {}),
            },
        },
        { $unwind: "$attempts" },
        {
            $group: {
                _id: "$attempts.subjectId",
                total: { $sum: 1 },
                incorrect: {
                    $sum: { $cond: [{ $eq: ["$attempts.isCorrect", false] }, 1, 0] },
                },
            },
        },
        {
            $project: {
                _id: 0,
                subjectId: "$_id",
                total: 1,
                incorrect: 1,
                incorrectRate: {
                    $round: [
                        { $multiply: [{ $divide: ["$incorrect", "$total"] }, 100] },
                        0,
                    ],
                },
            },
        },

        // ৫০% বা তার বেশি incorrect হলেই weak topic
        { $match: { incorrectRate: { $gte: 50 } } },

        {
            $lookup: {
                from: "subjects",
                localField: "subjectId",
                foreignField: "_id",
                as: "subjectDetails",
            },
        },
        { $unwind: { path: "$subjectDetails", preserveNullAndEmptyArrays: true } },

        {
            $project: {
                subjectId: 1,
                name: "$subjectDetails.name",
                total: 1,
                incorrect: 1,
                incorrectRate: 1,
            },
        },

        // সবচেয়ে weak আগে
        { $sort: { incorrectRate: -1 } },
    ]);

    return { weakTopics: result };
};


const getInProgressSessions = async (user: IUser, query: Record<string, unknown> = {}) => {
    const now = new Date();
    const selectedCategory = (query.category as string) || (query.examType as string) || (user.plan as string);
    const programMatch = buildProgramFilter(selectedCategory, query, user);

    const sessions = await QuizSession.find({
        user: user._id,
        examType: selectedCategory as TExamTypes,
        status: { $in: [QUIZ_STATUS.IN_PROGRESS] },
        ...(programMatch || {}),
    })
        .select("title testId examType subjectIds departmentIds programId year mode durationSeconds startedAt lastActivityAt currentIndex totalQuestions attempts status questionIds updatedAt")
        .populate({
            path: "testId",
            select: "title year faculty departments mandatorySubjects electiveSubjects",
            populate: [
                { path: "mandatorySubjects", select: "name nameInEnglish nameInAlbanian" },
                { path: "electiveSubjects", select: "name nameInEnglish nameInAlbanian" },
                { path: "faculty", select: "name nameInEnglish nameInAlbanian" },
                { path: "departments", select: "name nameInEnglish nameInAlbanian" },
            ],
        })
        .populate("subjectIds", "name nameInEnglish nameInAlbanian")
        .sort({ lastActivityAt: -1, updatedAt: -1 })
        .lean();

    const uniqueSessions: any[] = [];

    for (const s of sessions as any[]) {
        const isUntimed = s.mode === "untimed" || s.durationSeconds >= 86400;
        const expireAt = new Date(s.startedAt).getTime() + s.durationSeconds * 1000;
        const remainingSeconds = isUntimed ? 0 : Math.max(0, (expireAt - now.getTime()) / 1000);

        const isExpired = !isUntimed && (s.status === QUIZ_STATUS.EXPIRED || remainingSeconds <= 0);
        if (isExpired) {
            // Auto-complete expired timed sessions immediately so they move out of Continue Where You Left Off
            if (s.status === QUIZ_STATUS.IN_PROGRESS) {
                const uniqueAtt = getUniqueAttempts(s.attempts || []);
                const cCount = uniqueAtt.filter((a: any) => a.isCorrect).length;
                const incCount = uniqueAtt.filter((a: any) => !a.isCorrect).length;
                await QuizSession.updateOne(
                    { _id: s._id, status: QUIZ_STATUS.IN_PROGRESS },
                    {
                        $set: {
                            status: QUIZ_STATUS.COMPLETED,
                            completedAt: new Date(expireAt),
                            attempts: uniqueAtt,
                            correctCount: cCount,
                            incorrectCount: incCount,
                        },
                    }
                );
            }
            continue; // Skip expired/completed sessions
        }

        // Every unfinished attempt counts toward the session limit, so every one
        // is listed (nothing hidden), newest activity first.
        uniqueSessions.push({ ...s, remainingSeconds, isUntimed, isExpired });
    }

    // Default: list everything up to the configured limit (20).
    // The app can still ask for fewer with ?limit=5 (e.g. a home-screen preview).
    const sessionLimit = config.quiz_session_limit || 20;
    const requestedLimit = Number(query.limit);
    const listLimit = requestedLimit > 0 ? requestedLimit : sessionLimit;
    const totalInProgress = uniqueSessions.length;
    uniqueSessions.splice(listLimit);

    const result = uniqueSessions.map((s) => {
        const testDoc = s.testId as any;
        const subjectsList = (s.subjectIds as any[]) || [];

        // Check if elective subject exists in this test
        let electiveSubjectName = "";
        let electiveSubjectNameEn: string | null = null;
        let electiveSubjectNameSq: string | null = null;
        if (testDoc && testDoc.electiveSubjects && Array.isArray(testDoc.electiveSubjects)) {
            const electiveDocs = testDoc.electiveSubjects as any[];
            const electiveSubjectIds = electiveDocs.map((es) => es._id?.toString() || es.toString());
            const matchedElective = subjectsList.find((sub: any) =>
                electiveSubjectIds.includes(sub._id ? sub._id.toString() : sub.toString())
            );
            if (matchedElective) {
                electiveSubjectNameEn = matchedElective.nameInEnglish || matchedElective.name || null;
                electiveSubjectNameSq = matchedElective.nameInAlbanian || matchedElective.name || null;
                electiveSubjectName = user.language === "albanian"
                    ? (electiveSubjectNameSq || "")
                    : (electiveSubjectNameEn || "");
            }
        }

        let title = s.title;
        if (testDoc?.title) {
            title = electiveSubjectName ? `${testDoc.title} – ${electiveSubjectName}` : testDoc.title;
        } else if (!title) {
            const subjectNames = subjectsList
                .map((sub: any) => (user.language === "albanian" ? sub.nameInAlbanian : sub.nameInEnglish) || sub.name)
                .filter(Boolean)
                .join(", ");
            title = subjectNames ? subjectNames : `${s.examType}`;
        }

        // Find the first unanswered question index
        const answeredQuestionSet = new Set((s.attempts || []).map((a: any) => a.questionId.toString()));
        let nextUnansweredIndex = 0;
        if (s.questionIds && s.questionIds.length > 0) {
            for (let i = 0; i < s.questionIds.length; i++) {
                if (!answeredQuestionSet.has(s.questionIds[i].toString())) {
                    nextUnansweredIndex = i;
                    break;
                }
            }
        }

        const programName =
            testDoc?.departments && Array.isArray(testDoc.departments) && testDoc.departments.length > 0
                ? testDoc.departments
                    .map((d: any) =>
                        user.language === "albanian"
                            ? d.nameInAlbanian || d.name
                            : d.nameInEnglish || d.name
                    )
                    .filter(Boolean)
                    .join(", ")
                : testDoc?.faculty
                    ? user.language === "albanian"
                        ? testDoc.faculty.nameInAlbanian || testDoc.faculty.name
                        : testDoc.faculty.nameInEnglish || testDoc.faculty.name
                    : s.examType === EXAM_TYPES.ENTRANCE_EXAM && user.faculty
                        ? user.faculty
                        : null;

        const firstSubject = subjectsList[0] as any;
        const subjectId = firstSubject?._id ?? null;
        const subjectNameEn = firstSubject ? (firstSubject.nameInEnglish || firstSubject.name) : null;
        const subjectNameSq = firstSubject ? (firstSubject.nameInAlbanian || firstSubject.name) : null;
        const subjectName = firstSubject
            ? (user.language === "english" ? subjectNameEn : subjectNameSq)
            : null;

        const resolvedProgramId =
            s.programId ||
            (Array.isArray(s.departmentIds) && s.departmentIds.length > 0
                ? s.departmentIds[0]?.toString()
                : null) ||
            (testDoc?.departments && Array.isArray(testDoc.departments) && testDoc.departments.length > 0
                ? (testDoc.departments[0]?._id?.toString() || testDoc.departments[0]?.toString() || null)
                : null);

        return {
            sessionId: s._id,
            title,
            quizType: testDoc?._id ? "simulation" : "practice",
            examType: s.examType,
            year: s.year ?? testDoc?.year ?? null,
            testId: testDoc?._id ?? null,
            testTitle: testDoc?.title ?? null,
            subjectId,
            subjectName,
            subjectNameEn,
            subjectNameSq,
            electiveSubjectName: electiveSubjectName || null,
            electiveSubjectNameEn,
            electiveSubjectNameSq,
            programId: resolvedProgramId,
            programName,
            status: s.isExpired ? "expired" : "in_progress",
            currentIndex: s.currentIndex,
            nextUnansweredIndex,
            answeredCount: getUniqueAttempts(s.attempts || []).length,
            totalQuestions: s.totalQuestions,
            remainingSeconds: s.isUntimed ? 0 : Math.floor(s.remainingSeconds),
            isUntimed: s.isUntimed,
            mode: s.mode || (s.isUntimed ? "untimed" : "timed"),
            startedAt: s.startedAt,
            lastActivityAt: s.lastActivityAt || s.updatedAt || s.startedAt,
        };
    });

    return { sessions: result, total: totalInProgress, limit: sessionLimit };
};


const getRecentActivity = async (user: IUser, query: Record<string, unknown> = {}) => {
    const hasPagination = query.page !== undefined || query.limit !== undefined;
    const page = Math.max(1, Number(query.page) || 1);
    const limit = hasPagination ? Math.max(1, Number(query.limit) || 20) : 0;
    const skip = hasPagination ? (page - 1) * limit : 0;

    const selectedCategory =
        (query.category as string) ||
        (query.examType as string) ||
        (user.plan as string);
    const programMatch = buildProgramFilter(selectedCategory, query, user);

    const filter: Record<string, unknown> = {
        user: user._id,
        ...(selectedCategory ? { examType: selectedCategory as TExamTypes } : {}),
        ...(programMatch || {}),
        status: QUIZ_STATUS.COMPLETED,
    };

    const sessionQuery = QuizSession.find(filter)
        .select("title testId examType subjectIds year mode correctCount totalQuestions attempts completedAt")
        .populate({
            path: "testId",
            select: "title year faculty departments electiveSubjects",
            populate: [
                { path: "electiveSubjects", select: "name nameInEnglish nameInAlbanian" },
                { path: "faculty", select: "name nameInEnglish nameInAlbanian" },
                { path: "departments", select: "name nameInEnglish nameInAlbanian" },
            ],
        })
        .populate("subjectIds", "name nameInEnglish nameInAlbanian")
        .sort({ completedAt: -1 });

    if (hasPagination) {
        sessionQuery.skip(skip).limit(limit);
    }

    const [sessions, total] = await Promise.all([
        sessionQuery.lean(),
        QuizSession.countDocuments(filter),
    ]);

    const now = new Date();
    const result = (sessions as any[]).map((s) => {
        const uniqueAtt = getUniqueAttempts(s.attempts || []);
        const computedCorrect = uniqueAtt.length > 0
            ? uniqueAtt.filter((a: any) => a.isCorrect).length
            : (s.correctCount || 0);
        const scorePercent = s.totalQuestions > 0
            ? Math.round((computedCorrect / s.totalQuestions) * 100)
            : 0;

        // time ago
        const diffMs = now.getTime() - new Date(s.completedAt!).getTime();
        const diffMins = Math.floor(diffMs / 60000);
        const diffHours = Math.floor(diffMins / 60);
        const diffDays = Math.floor(diffHours / 24);

        let timeAgo: string;
        if (diffMins < 60) timeAgo = `${diffMins} min ago`;
        else if (diffHours < 24) timeAgo = `${diffHours} hour ago`;
        else timeAgo = `${diffDays} day ago`;

        const testDoc = s.testId as any;
        const subjectsList = (s.subjectIds as any[]) || [];

        let electiveSubjectName: string | null = null;
        if (testDoc && testDoc.electiveSubjects && Array.isArray(testDoc.electiveSubjects)) {
            const electiveIds = (testDoc.electiveSubjects as any[]).map((es) =>
                es._id ? es._id.toString() : es.toString()
            );
            const matchedElective = subjectsList.find((sub: any) =>
                electiveIds.includes(sub._id ? sub._id.toString() : sub.toString())
            );
            if (matchedElective) {
                electiveSubjectName =
                    user.language === "albanian"
                        ? matchedElective.nameInAlbanian || matchedElective.name
                        : matchedElective.nameInEnglish || matchedElective.name;
            }
        }

        const programName =
            testDoc?.departments && Array.isArray(testDoc.departments) && testDoc.departments.length > 0
                ? testDoc.departments
                    .map((d: any) =>
                        user.language === "albanian"
                            ? d.nameInAlbanian || d.name
                            : d.nameInEnglish || d.name
                    )
                    .filter(Boolean)
                    .join(", ")
                : testDoc?.faculty
                    ? user.language === "albanian"
                        ? testDoc.faculty.nameInAlbanian || testDoc.faculty.name
                        : testDoc.faculty.nameInEnglish || testDoc.faculty.name
                    : s.examType === EXAM_TYPES.ENTRANCE_EXAM && user.faculty
                        ? user.faculty
                        : null;

        // subject names
        const subjectNames = subjectsList
            .map((sub: any) => (user.language === 'english' ? sub.nameInEnglish : sub.nameInAlbanian) || sub.name)
            .filter(Boolean)
            .join(", ");

        const firstSubject = subjectsList[0] as any;
        const subjectId = firstSubject?._id ?? null;
        const subjectNameEn = firstSubject ? (firstSubject.nameInEnglish || firstSubject.name) : null;
        const subjectNameSq = firstSubject ? (firstSubject.nameInAlbanian || firstSubject.name) : null;
        const subjectName = firstSubject
            ? (user.language === "english" ? subjectNameEn : subjectNameSq)
            : null;

        const title = testDoc?.title || s.title || (subjectNames ? subjectNames : s.examType);

        return {
            sessionId: s._id,
            title,
            quizType: testDoc?._id ? "simulation" : "practice",
            examType: s.examType,
            mode: s.mode || (testDoc?._id ? "timed" : "untimed"),
            year: s.year ?? testDoc?.year ?? null,
            testId: testDoc?._id ?? null,
            testTitle: testDoc?.title ?? null,
            subjectId,
            subjectName,
            subjectNameEn,
            subjectNameSq,
            electiveSubjectName,
            programName,
            subjectNames: subjectNames || title,
            scorePercent,
            score: `${computedCorrect}/${s.totalQuestions}`,
            completedAt: s.completedAt,
            timeAgo,
        };
    });

    return {
        activities: result,
        total,
        meta: {
            total,
            page,
            limit: hasPagination ? limit : total,
            totalPages: hasPagination ? Math.ceil(total / limit) : 1,
        },
    };
};

const getStudyProgress = async (user: IUser, query: Record<string, unknown> = {}) => {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const selectedCategory =
        (query.category as string) ||
        (query.examType as string) ||
        (user.plan as string);
    const programMatch = buildProgramFilter(selectedCategory, query, user);

    const allCompleted = await QuizSession.find({
        user: user._id,
        ...(selectedCategory ? { examType: selectedCategory as TExamTypes } : {}),
        ...(programMatch || {}),
        status: QUIZ_STATUS.COMPLETED,
    })
        .select("testId totalQuestions correctCount incorrectCount attempts durationSeconds startedAt completedAt")
        .lean();

    let totalQuestionsPracticed = 0;
    let totalCorrectAnswers = 0;
    let totalStudyTimeSeconds = 0;
    let bestScorePercent = 0;
    let mockTestsCompleted = 0;

    let last7Questions = 0;
    let last7Correct = 0;
    let last7StudyTime = 0;
    let last7Quizzes = 0;

    for (const s of allCompleted as any[]) {
        const uniqueAtt = getUniqueAttempts(s.attempts || []);
        // Count ONLY actually answered questions, never totalQuestions
        const answeredCount = uniqueAtt.length;
        const cCount = uniqueAtt.filter((a: any) => a.isCorrect).length;
        const qTotal = s.totalQuestions || 0;
        const sessionScore = qTotal > 0 ? Math.round((cCount / qTotal) * 100) : 0;
        if (sessionScore > bestScorePercent) {
            bestScorePercent = sessionScore;
        }
        if (s.testId) {
            mockTestsCompleted += 1;
        }

        const elapsed =
            s.completedAt && s.startedAt
                ? Math.max(
                    0,
                    Math.min(
                        s.durationSeconds && s.durationSeconds < 86400 ? s.durationSeconds : 3600,
                        Math.floor((new Date(s.completedAt).getTime() - new Date(s.startedAt).getTime()) / 1000)
                    )
                )
                : 0;

        totalQuestionsPracticed += answeredCount;
        totalCorrectAnswers += cCount;
        totalStudyTimeSeconds += elapsed;

        if (s.completedAt && new Date(s.completedAt) >= sevenDaysAgo) {
            last7Questions += answeredCount;
            last7Correct += cCount;
            last7StudyTime += elapsed;
            last7Quizzes += 1;
        }
    }

    const accuracyPercent =
        totalQuestionsPracticed > 0
            ? Math.round((totalCorrectAnswers / totalQuestionsPracticed) * 100)
            : 0;

    return {
        category: selectedCategory || null,
        quizzesTaken: allCompleted.length,
        mockTestsCompleted,
        questionsPracticed: totalQuestionsPracticed,
        bestScorePercent,
        totalQuestionsPracticed,
        totalCorrectAnswers,
        correctAnswers: totalCorrectAnswers,
        accuracyPercent,
        totalQuizzesCompleted: allCompleted.length,
        totalStudyTimeSeconds,
        studyTimeSeconds: totalStudyTimeSeconds,
        last7Days: {
            questionsPracticed: last7Questions,
            correctAnswers: last7Correct,
            studyTimeSeconds: last7StudyTime,
            quizzesCompleted: last7Quizzes,
        },
    };
};

export const userDashboardService = {
    getExamReadiness,
    getWeakTopics,
    getInProgressSessions,
    getRecentActivity,
    getSubscription,
    getPlatformStats,
    getStudyProgress,
}


/**
 * Public-facing platform statistics for landing/home page.
 * Returns: total questions, total tests, total subjects, practice modes count.
 */
async function getPlatformStats() {
    const [totalQuestions, totalTests, totalSubjects] = await Promise.all([
        Question.countDocuments({ isActive: true }),
        Test.countDocuments({ isActive: true }),
        Subject.countDocuments({ isActive: true }),
    ]);

    // Practice modes = number of distinct exam types (semi_matura, matura, provime)
    const practiceModes = Object.values(EXAM_TYPES).length;

    return {
        practiceQuestions: totalQuestions,
        fullExamTests: totalTests,
        subjectsCovered: totalSubjects,
        practiceModes,
    };
}
