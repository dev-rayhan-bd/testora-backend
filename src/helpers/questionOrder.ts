import { Types } from "mongoose";

export interface IOrderableQuestion {
  _id: Types.ObjectId | string;
  subject?: Types.ObjectId | string | null;
  passage?: Types.ObjectId | string | null;
  order?: number | null;
  [key: string]: any;
}

export interface ITestSubjectConfig {
  mandatorySubjects?: Array<Types.ObjectId | string | { _id: Types.ObjectId | string }>;
  electiveSubjects?: Array<Types.ObjectId | string | { _id: Types.ObjectId | string }>;
  subjects?: Array<Types.ObjectId | string | { _id: Types.ObjectId | string }>;
}

const extractIdStr = (val: any): string | null => {
  if (!val) return null;
  if (typeof val === "string") return val;
  if (val._id) return val._id.toString();
  if (typeof val.toString === "function") return val.toString();
  return null;
};

/**
 * Deterministically orders exam questions for Study Archive & Full Exam Simulation:
 * 1. Subjects follow the exact order defined on the Test configuration
 *    (mandatorySubjects -> electiveSubjects -> subjects).
 * 2. Within each subject, questions follow explicit `order` (if set),
 *    falling back to their baseline insertion order (`_id` ascending).
 *    Using `order ?? (baselineIndex + 1)` allows inserting new questions
 *    between existing ones (e.g. order: 5.5) without modifying old questions.
 * 3. Questions sharing the same `passage` within a subject are kept contiguous
 *    starting at the position of that passage's earliest question.
 */
export function sortExamQuestionsDeterministic<T extends IOrderableQuestion>(
  questions: T[],
  testConfig?: ITestSubjectConfig | null
): T[] {
  if (!questions || questions.length === 0) return [];

  // 1. Build subject rank map from test configuration
  const subjectRankMap = new Map<string, number>();
  const addSubjectsToRank = (list?: any[]) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const idStr = extractIdStr(item);
      if (idStr && !subjectRankMap.has(idStr)) {
        subjectRankMap.set(idStr, subjectRankMap.size);
      }
    }
  };

  addSubjectsToRank(testConfig?.mandatorySubjects);
  addSubjectsToRank(testConfig?.electiveSubjects);
  addSubjectsToRank(testConfig?.subjects);

  // 2. Group questions by subject
  const subjectGroups = new Map<string, T[]>();
  for (const q of questions) {
    const subjKey = extractIdStr(q.subject) ?? "__unassigned__";
    if (!subjectGroups.has(subjKey)) {
      subjectGroups.set(subjKey, []);
    }
    subjectGroups.get(subjKey)!.push(q);
  }

  // 3. Sort subject keys by test configuration rank
  const sortedSubjectKeys = Array.from(subjectGroups.keys()).sort((a, b) => {
    const rankA = subjectRankMap.get(a) ?? Number.MAX_SAFE_INTEGER;
    const rankB = subjectRankMap.get(b) ?? Number.MAX_SAFE_INTEGER;
    if (rankA !== rankB) return rankA - rankB;
    return a.localeCompare(b);
  });

  // 4. Within each subject, sort by effective order and keep passage groups contiguous in-place
  const finalOrdered: T[] = [];

  for (const subjKey of sortedSubjectKeys) {
    const group = subjectGroups.get(subjKey)!;

    // Baseline insertion order (_id ascending)
    const idSorted = [...group].sort((a, b) =>
      extractIdStr(a._id)!.localeCompare(extractIdStr(b._id)!)
    );

    const baselineIndexMap = new Map<string, number>();
    idSorted.forEach((q, idx) => {
      baselineIndexMap.set(extractIdStr(q._id)!, idx + 1);
    });

    const getEffectiveOrder = (q: T): number => {
      if (q.order !== null && q.order !== undefined && !Number.isNaN(Number(q.order))) {
        return Number(q.order);
      }
      return baselineIndexMap.get(extractIdStr(q._id)!) ?? 0;
    };

    const orderSorted = [...idSorted].sort((a, b) => {
      const orderDiff = getEffectiveOrder(a) - getEffectiveOrder(b);
      if (orderDiff !== 0) return orderDiff;
      return extractIdStr(a._id)!.localeCompare(extractIdStr(b._id)!);
    });

    // Keep passage-linked questions contiguous at the position of the first question of that passage
    const emittedIds = new Set<string>();
    const passageGroups = new Map<string, T[]>();
    for (const q of orderSorted) {
      const pId = extractIdStr(q.passage);
      if (pId) {
        if (!passageGroups.has(pId)) passageGroups.set(pId, []);
        passageGroups.get(pId)!.push(q);
      }
    }

    for (const q of orderSorted) {
      const qId = extractIdStr(q._id)!;
      if (emittedIds.has(qId)) continue;

      const pId = extractIdStr(q.passage);
      if (pId && passageGroups.has(pId)) {
        for (const pq of passageGroups.get(pId)!) {
          const pqId = extractIdStr(pq._id)!;
          if (!emittedIds.has(pqId)) {
            emittedIds.add(pqId);
            finalOrdered.push(pq);
          }
        }
      } else {
        emittedIds.add(qId);
        finalOrdered.push(q);
      }
    }
  }

  return finalOrdered;
}
