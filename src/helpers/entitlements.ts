import { Types } from "mongoose";
import { ACCESS_TYPES, EXAM_TYPES } from "../interfaces";
import { IUser } from "../app/modules/user/user.interface";
import Subscription from "../app/modules/subscription/subscription.model";
import { SUBSCRIPTION_STATUS } from "../app/modules/subscription/subscription.constant";
import Faculty from "../app/modules/faculty/faculty.model";
import Department from "../app/modules/department/department.model";

export type TStandardizedPlanStatus =
  | "matura"
  | "semi_matura"
  | "provime"
  | "full_access"
  | null;

export interface IUserEntitlements {
  hasActiveSubscription: boolean;
  planStatus: TStandardizedPlanStatus;
  planName: string | null;
  packageDuration: string | null;
  subscriptionStartDate: string | null;
  purchasedPlans: string[];
  purchasedFaculties: string[];
  purchasedPrograms: string[];
  subscriptionExpiresAt: string | null;
}

export const normalizePlanStatus = (
  rawPlan?: string | null
): TStandardizedPlanStatus => {
  if (!rawPlan) return null;
  const p = rawPlan.toLowerCase().trim().replace(/[-_]/g, "");
  if (p.includes("full")) return "full_access";
  if (p.includes("semi")) return "semi_matura";
  if (p.includes("matur")) return "matura";
  if (p.includes("provim") || p.includes("entrance")) return "provime";
  return null;
};

export const getUserEntitlements = async (
  user: IUser | { _id: Types.ObjectId | string; plan?: string; faculty?: string; purchasedFaculties?: any[]; purchasedPrograms?: any[] }
): Promise<IUserEntitlements> => {
  if (!user || !user._id) {
    return {
      hasActiveSubscription: false,
      planStatus: null,
      planName: null,
      packageDuration: null,
      subscriptionStartDate: null,
      purchasedPlans: [],
      purchasedFaculties: [],
      purchasedPrograms: [],
      subscriptionExpiresAt: null,
    };
  }

  const now = new Date();
  // Find ALL active subscriptions that have not expired
  const activeSubscriptions = await Subscription.find({
    user: user._id,
    status: SUBSCRIPTION_STATUS.ACTIVE,
    $or: [
      { expiryDate: { $gte: now } },
      { endDate: { $gte: now } },
    ],
  })
    .sort({ expiryDate: -1, createdAt: -1 })
    .lean();

  // If user has NO active subscription in DB, they are purely a free user!
  // Choosing a plan via /user/choose-plan only selects the browsing category.
  if (!activeSubscriptions || activeSubscriptions.length === 0) {
    return {
      hasActiveSubscription: false,
      planStatus: null,
      planName: null,
      packageDuration: null,
      subscriptionStartDate: null,
      purchasedPlans: [],
      purchasedFaculties: [],
      purchasedPrograms: [],
      subscriptionExpiresAt: null,
    };
  }

  const computePackageDuration = (sub: any): string | null => {
    const start = sub.activatedAt || sub.startDate || sub.createdAt;
    const end = sub.expiryDate || sub.endDate;
    if (!start || !end) return null;
    const diffDays = Math.round((new Date(end).getTime() - new Date(start).getTime()) / (1000 * 60 * 60 * 24));
    if (diffDays >= 330) return "1 Year";
    if (diffDays >= 160) return "6 Months";
    if (diffDays >= 75) return "3 Months";
    if (diffDays >= 25) return "1 Month";
    if (diffDays >= 6) return "1 Week";
    return `${Math.max(1, diffDays)} Days`;
  };

  const primarySub = activeSubscriptions[0] as any;
  const subscriptionStartDateRaw = primarySub?.activatedAt || primarySub?.startDate || primarySub?.createdAt;
  const subscriptionStartDate = subscriptionStartDateRaw ? new Date(subscriptionStartDateRaw).toISOString() : null;
  const packageDuration = primarySub ? computePackageDuration(primarySub) : null;

  const purchasedPlansSet = new Set<string>();
  let hasFullAccess = false;
  let latestExpiresAt: Date | null = null;
  let primaryPlanStatus: TStandardizedPlanStatus = null;

  for (const sub of activeSubscriptions) {
    const exp = sub.expiryDate || (sub as any).endDate;
    if (exp) {
      const expDate = new Date(exp);
      if (!latestExpiresAt || expDate > latestExpiresAt) {
        latestExpiresAt = expDate;
      }
    }

    const norm = normalizePlanStatus(sub.plan);
    if (norm === "full_access") {
      hasFullAccess = true;
    } else if (norm === "matura") {
      purchasedPlansSet.add(EXAM_TYPES.MATURA);
      if (!primaryPlanStatus) primaryPlanStatus = "matura";
    } else if (norm === "semi_matura") {
      purchasedPlansSet.add(EXAM_TYPES.SEMI_MATURA);
      if (!primaryPlanStatus) primaryPlanStatus = "semi_matura";
    } else if (norm === "provime") {
      purchasedPlansSet.add(EXAM_TYPES.ENTRANCE_EXAM);
      if (!primaryPlanStatus) primaryPlanStatus = "provime";
    }
  }

  let purchasedPlans: string[] = [];
  let planStatus: TStandardizedPlanStatus = null;

  if (hasFullAccess) {
    purchasedPlans = [
      EXAM_TYPES.MATURA,
      EXAM_TYPES.SEMI_MATURA,
      EXAM_TYPES.ENTRANCE_EXAM,
    ];
    planStatus = "full_access";
  } else {
    purchasedPlans = Array.from(purchasedPlansSet);
    if (
      purchasedPlans.includes(EXAM_TYPES.MATURA) &&
      purchasedPlans.includes(EXAM_TYPES.SEMI_MATURA) &&
      purchasedPlans.includes(EXAM_TYPES.ENTRANCE_EXAM)
    ) {
      planStatus = "full_access";
    } else if (purchasedPlans.length > 1) {
      planStatus =
        normalizePlanStatus((user as any).plan) ||
        primaryPlanStatus ||
        "full_access";
    } else {
      planStatus =
        primaryPlanStatus ||
        normalizePlanStatus((user as any).plan) ||
        null;
    }
  }

  if (purchasedPlans.length === 0) {
    return {
      hasActiveSubscription: false,
      planStatus: null,
      planName: null,
      packageDuration: null,
      subscriptionStartDate: null,
      purchasedPlans: [],
      purchasedFaculties: [],
      purchasedPrograms: [],
      subscriptionExpiresAt: null,
    };
  }

  // Resolve purchased faculties & programs ONLY for paid provime/full_access subscriptions
  const purchasedFacultiesSet = new Set<string>();
  const purchasedProgramsSet = new Set<string>();

  if (purchasedPlans.includes(EXAM_TYPES.ENTRANCE_EXAM) || hasFullAccess) {
    const rawPurchasedFaculties = (user as any).purchasedFaculties || [];
    for (const f of rawPurchasedFaculties) {
      if (f) {
        purchasedFacultiesSet.add(f.toString());
      }
    }
    const rawPurchasedPrograms = (user as any).purchasedPrograms || [];
    for (const p of rawPurchasedPrograms) {
      if (p) {
        purchasedProgramsSet.add(p.toString());
      }
    }
    if (purchasedFacultiesSet.size > 0 && purchasedProgramsSet.size === 0) {
      const deptDocs = await Department.find({
        faculty: { $in: Array.from(purchasedFacultiesSet) },
      })
        .select("_id")
        .lean();
      for (const d of deptDocs) {
        purchasedProgramsSet.add(d._id.toString());
      }
    }
  }

  const purchasedFaculties = Array.from(purchasedFacultiesSet);
  const purchasedPrograms = Array.from(purchasedProgramsSet);

  const planNameMap: Record<string, string> = {
    full_access: "Full Access",
    matura: "Matura",
    semi_matura: "Semi-Matura",
    provime: "Entrance Exams",
  };
  const planName = planStatus ? planNameMap[planStatus] || planStatus : null;

  return {
    hasActiveSubscription: true,
    planStatus,
    planName,
    packageDuration,
    subscriptionStartDate,
    purchasedPlans,
    purchasedFaculties,
    purchasedPrograms,
    subscriptionExpiresAt: latestExpiresAt ? latestExpiresAt.toISOString() : null,
  };
};

export const isUserEntitledToTest = (
  entitlements: IUserEntitlements,
  test: {
    access?: string;
    examType: string;
    faculty?: any;
    departments?: any[];
  }
): boolean => {
  // If test is free, anyone can access
  if (test.access === ACCESS_TYPES.FREE || test.access === "free") {
    return true;
  }

  // If user has no active subscription, premium is locked
  if (!entitlements.hasActiveSubscription) {
    return false;
  }

  const examType = test.examType;
  if (!entitlements.purchasedPlans.includes(examType)) {
    return false;
  }

  // If provime, verify per-program (departments) first, then faculty
  if (examType === EXAM_TYPES.ENTRANCE_EXAM || examType === "provime") {
    const testDeptIds = Array.isArray(test.departments)
      ? test.departments
          .map((d: any) =>
            typeof d === "object" && d?._id ? d._id.toString() : d?.toString()
          )
          .filter(Boolean)
      : [];

    if (testDeptIds.length > 0 && entitlements.purchasedPrograms.length > 0) {
      return testDeptIds.some((id) => entitlements.purchasedPrograms.includes(id));
    }

    if (!test.faculty) {
      return true; // if test has no faculty/program restriction, allowed
    }

    const testFacultyId =
      typeof test.faculty === "object" && test.faculty?._id
        ? test.faculty._id.toString()
        : test.faculty.toString();

    return entitlements.purchasedFaculties.includes(testFacultyId);
  }

  return true;
};

