import { Types } from 'mongoose';
import { randomUserImage } from '../../../utilities/randomUserImage';
import { uploadToCloudinary } from '../../cloudinary/uploadImageToCLoudinary';
import { storageService } from '../../services/storage.service';
import { BadRequestError } from '../../errors/request/apiError';
import { getUserEntitlements } from '../../../helpers/entitlements';

import { sendVerificationOtp } from '../auth/auth.utils';
import { USER_ROLE, USER_STATUS } from './user.constant';
import { IUser, TProfileImage } from './user.interface';
import User from './user.model';
import Faculty from '../faculty/faculty.model';
import Department from '../department/department.model';
import { sendPushNotificationToToken } from '../../../helpers/firebaseNotification';
import { TRegistrationPayload, TUserLanguagePayload, TUserProfileUpdatePayload } from './user.validations';

// Helper to keep firstName, lastName, and fullName in sync
const resolveNames = (input: { firstName?: string; lastName?: string; fullName?: string }) => {
  let firstName = input.firstName?.trim() || undefined;
  let lastName = input.lastName?.trim() || undefined;
  let fullName = input.fullName?.trim() || undefined;

  if ((firstName || lastName) && !fullName) {
    fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
  } else if (fullName && !firstName && !lastName) {
    const parts = fullName.split(/\s+/);
    firstName = parts[0] || '';
    lastName = parts.slice(1).join(' ') || '';
  }

  return { firstName, lastName, fullName };
};

// create account
const createAccount = async (payload: TRegistrationPayload) => {
  const { firstName, lastName, fullName } = resolveNames(payload);
  if (!fullName) {
    throw new BadRequestError('Full name or first/last name is required');
  }

  const existingUser = await User.findOne({ email: payload.email }).select('+password');

  if (existingUser) {
    if (existingUser.deletedAt) {
      // Restore user
      existingUser.deletedAt = null;
      existingUser.status = USER_STATUS.ACTIVE;
      existingUser.password = payload.password;
      existingUser.fullName = fullName;
      if (firstName !== undefined) existingUser.firstName = firstName;
      if (lastName !== undefined) existingUser.lastName = lastName;
      existingUser.verification.emailVerifiedAt = null; // reset verification
      if (payload.fcmToken) {
        existingUser.fcmToken = payload.fcmToken;
      }

      try {
        await sendVerificationOtp(existingUser._id, payload.email);
      } catch {
        // Mail failed — don't restore, keep as deleted
        throw new BadRequestError('Failed to send verification email. Try again.');
      }

      // Save only after mail succeeds
      await existingUser.save();
      return { status: 'UNVERIFIED' };
    }

    if (existingUser.status === USER_STATUS.BLOCKED) {
      throw new BadRequestError('This account is blocked. Contact support.');
    }

    if (existingUser.status === USER_STATUS.DISABLED) {
      throw new BadRequestError('This account is currently disabled. Please login again to enable it.');
    }

    if (!existingUser.verification.emailVerifiedAt) {
      if (payload.fcmToken) {
        existingUser.fcmToken = payload.fcmToken;
        await existingUser.save();
      }
      await sendVerificationOtp(existingUser._id, payload.email);
      return { status: 'UNVERIFIED' };
    }

    throw new BadRequestError('An account with this email already exists.');
  }

  // Create user without saving to DB first
  const newUser = new User({
    ...payload,
    firstName: firstName || null,
    lastName: lastName || null,
    fullName,
    fcmToken: payload.fcmToken || null,
    avatar: null,
    role: USER_ROLE.STUDENT,
    status: USER_STATUS.ACTIVE,
  });

  try {
    await sendVerificationOtp(newUser._id, payload.email);
  } catch {
    // Mail failed — don't save user to DB
    throw new BadRequestError('Failed to send verification email. Try again.');
  }

  // Save only after mail succeeds
  await newUser.save();

  return { id: newUser._id, email: newUser.email };
};


const updateUserProfileImage = async (user: IUser, files: TProfileImage) => {
  if (!files?.profile_image?.length) {
    throw new BadRequestError('No profile image provided');
  }

  // save old urls
  const oldAvatarUrl = user.avatar;

  let newProfileImageUrl: string;

  try {
    const result = await uploadToCloudinary(
      files.profile_image[0],
      'profile_images'
    );

    if (!result?.secure_url) {
      throw new BadRequestError('Cloudinary upload failed');
    }

    newProfileImageUrl = result.secure_url;
  } catch (error) {
    throw new BadRequestError('Image upload failed');
  }

  try {

    user.avatar = newProfileImageUrl;
    await user.save();

  } catch (error) {
    // Rollback: delete the newly uploaded image
    await storageService.deleteFile(newProfileImageUrl).catch(() => {});
    throw error;
  }

  // Now safely delete the OLD image
  if (oldAvatarUrl && !STOCK_PLACEHOLDER_AVATARS.has(oldAvatarUrl)) {
    await storageService.deleteFile(oldAvatarUrl).catch(() => {});
  }

  return { avatar: newProfileImageUrl };
};

const removeUserProfileImage = async (user: IUser) => {
  const oldAvatarUrl = user.avatar;
  await User.findByIdAndUpdate(user._id, { $set: { avatar: null } });

  if (oldAvatarUrl && !STOCK_PLACEHOLDER_AVATARS.has(oldAvatarUrl)) {
    try {
      await storageService.deleteFile(oldAvatarUrl);
    } catch {
      // Ignore storage cleanup errors so DB removal succeeds
    }
  }

  return { avatar: null };
};

const updateUserLanguage = async (user: IUser, payload: TUserLanguagePayload) => {

  const result = await User.findByIdAndUpdate(
    user._id,
    { $set: { language: payload } },
    { new: true }
  );
  return {
    language: result?.language

  };
};

const updateUserProfile = async (user: IUser, payload: TUserProfileUpdatePayload) => {
  const updateData: any = { ...payload };
  if (payload.firstName !== undefined || payload.lastName !== undefined || payload.fullName !== undefined) {
    const mergedFirst = payload.firstName !== undefined ? payload.firstName : user.firstName;
    const mergedLast = payload.lastName !== undefined ? payload.lastName : user.lastName;
    const names = resolveNames({
      firstName: mergedFirst,
      lastName: mergedLast,
      fullName: payload.fullName,
    });
    if (names.firstName !== undefined) updateData.firstName = names.firstName;
    if (names.lastName !== undefined) updateData.lastName = names.lastName;
    if (names.fullName !== undefined) updateData.fullName = names.fullName;
  }

  const result = await User.findByIdAndUpdate(
    user._id,
    { $set: updateData },
    { new: true }
  );
  const split = resolveNames({ fullName: result?.fullName });
  return {
    firstName: result?.firstName ?? split.firstName ?? "",
    lastName: result?.lastName ?? split.lastName ?? "",
    fullName: result?.fullName,
    email: result?.email,
    city: result?.city,
    avatar: result?.avatar,
    plan: result?.plan,
  };
};

const STOCK_PLACEHOLDER_AVATARS = new Set([
  'https://img.freepik.com/free-vector/blue-circle-with-white-user_78370-4707.jpg',
  'https://cdn-icons-png.freepik.com/512/303/303593.png',
  'https://cdn-icons-png.flaticon.com/512/306/306205.png',
]);

const sanitizeAvatar = (avatar?: string | null): string | null => {
  if (!avatar || STOCK_PLACEHOLDER_AVATARS.has(avatar)) return null;
  return avatar;
};

// The account stores the faculty by name; resolve its id so the app can send it back to choose-plan.
const resolveFacultyId = async (faculty?: string | null): Promise<string | null> => {
  if (!faculty) return null;
  if (Types.ObjectId.isValid(faculty)) return faculty;
  const escaped = faculty.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`^${escaped}$`, 'i');
  const doc = await Faculty.findOne({
    $or: [{ name: regex }, { nameInAlbanian: regex }, { nameInEnglish: regex }],
  })
    .select('_id')
    .lean();
  return doc ? String(doc._id) : null;
};

const getUserProfile = async (user: IUser) => {
  const entitlements = await getUserEntitlements(user);
  const facultyId = await resolveFacultyId(user.faculty);
  const split = resolveNames({ fullName: user.fullName });

  return {
    firstName: user.firstName ?? split.firstName ?? "",
    lastName: user.lastName ?? split.lastName ?? "",
    fullName: user.fullName,
    email: user.email,
    city: user.city,
    avatar: sanitizeAvatar(user.avatar),
    plan: user.plan || null,
    faculty: user.faculty || null,
    facultyId,
    activeProgram: user.activeProgram || null,
    programId: user.activeProgram || null,
    activeDepartment: user.activeProgram || null,
    language: user.language,
    planStatus: entitlements.planStatus,
    planName: entitlements.planName,
    packageDuration: entitlements.packageDuration,
    subscriptionStartDate: entitlements.subscriptionStartDate,
    purchasedPlans: entitlements.purchasedPlans,
    purchasedFaculties: entitlements.purchasedFaculties,
    purchasedPrograms: entitlements.purchasedPrograms,
    subscriptionExpiresAt: entitlements.subscriptionExpiresAt,
  };
};

const choosePlan = async (
  user: IUser,
  payload: {
    plan: string;
    faculty?: string | null;
    activeProgram?: string;
    program?: string;
    programId?: string;
    department?: string;
    departmentId?: string;
  }
) => {
  user.plan = payload.plan;

  const isProvime = payload.plan === 'provime' || payload.plan === 'entrance_exam';
  if (!isProvime) {
    // Faculty and program belong to Entrance Exams only: clear them for Matura / Semimatura
    user.faculty = null;
    user.activeProgram = null;
  } else if (payload.faculty === null || (typeof payload.faculty === 'string' && payload.faculty.trim() === '')) {
    // Explicit reset: faculty null or "" clears the faculty and its program
    user.faculty = null;
    user.activeProgram = null;
  }
  if (isProvime && payload.faculty !== null && !(typeof payload.faculty === 'string' && payload.faculty.trim() === '')) {
    const chosenProgramRaw =
      payload.programId ??
      payload.activeProgram ??
      payload.program ??
      payload.departmentId ??
      payload.department;

    let resolvedFacultyName: string | undefined;
    let resolvedProgramId: string | null | undefined;

    if (chosenProgramRaw !== undefined) {
      const programStr = chosenProgramRaw ? String(chosenProgramRaw).trim() : '';
      if (!programStr) {
        resolvedProgramId = null;
      } else {
        let deptDoc = null;
        if (Types.ObjectId.isValid(programStr)) {
          deptDoc = await Department.findById(programStr).populate('faculty', 'name');
        } else {
          const escaped = programStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          deptDoc = await Department.findOne({
            $or: [
              { name: { $regex: new RegExp(`^${escaped}$`, 'i') } },
              { nameInEnglish: { $regex: new RegExp(`^${escaped}$`, 'i') } },
              { nameInAlbanian: { $regex: new RegExp(`^${escaped}$`, 'i') } },
              { slug: { $regex: new RegExp(`^${escaped}$`, 'i') } },
            ],
          }).populate('faculty', 'name');
        }
        if (deptDoc) {
          resolvedProgramId = deptDoc._id.toString();
          const deptFaculty = (deptDoc as any).faculty;
          if (deptFaculty && typeof deptFaculty === 'object' && deptFaculty.name) {
            resolvedFacultyName = deptFaculty.name;
          }
        } else {
          resolvedProgramId = programStr;
        }
      }
    }

    if (payload.faculty) {
      let facultyDoc = null;
      if (Types.ObjectId.isValid(payload.faculty)) {
        facultyDoc = await Faculty.findById(payload.faculty);
      } else {
        facultyDoc = await Faculty.findOne({
          name: { $regex: new RegExp(`^${payload.faculty.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }
        });
      }
      if (!facultyDoc) {
        throw new BadRequestError('Faculty not found with the provided ID or name.');
      }
      // If program resolved to a different faculty, keep program's faculty as authoritative
      const newFacultyName = resolvedFacultyName || facultyDoc.name;
      if (user.faculty && user.faculty !== newFacultyName && chosenProgramRaw === undefined) {
        // Faculty changed without a new program -> clear stale activeProgram
        user.activeProgram = null;
      }
      user.faculty = newFacultyName;
    } else if (resolvedFacultyName) {
      // Program was provided without faculty -> sync faculty to match the program
      user.faculty = resolvedFacultyName;
    }

    if (resolvedProgramId !== undefined) {
      user.activeProgram = resolvedProgramId;
    }
  }

  await user.save();
  return null;
};

const updateElectiveSubject = async (user: IUser, electiveSubjectId?: string | null) => {
  const value =
    electiveSubjectId && Types.ObjectId.isValid(electiveSubjectId)
      ? new Types.ObjectId(electiveSubjectId)
      : null;
  await User.findByIdAndUpdate(user._id, { $set: { electiveSubject: value } });
  return { electiveSubjectId: value ? value.toString() : null };
};


const getUserPlan = async (user: IUser) => {
  let faculty = null;
  let activeProgram = null;
  if (user.plan === 'provime') {
    faculty = user.faculty ? user.faculty : null;
    activeProgram = user.activeProgram ? user.activeProgram : null;
  }
  return {
    plan: user.plan ? user.plan : null,
    faculty,
    facultyId: await resolveFacultyId(faculty),
    activeProgram,
    programId: activeProgram,
  };
};

const updateFcmToken = async (userId: Types.ObjectId | string, fcmToken: string) => {
  const user = await User.findByIdAndUpdate(userId, { fcmToken }, { new: true });
  if (!user) {
    throw new BadRequestError('User not found');
  }
  return { fcmToken: user.fcmToken };
};

const testPushNotification = async (
  currentUser: IUser,
  payload: { title?: string; body?: string; fcmToken?: string }
) => {
  const targetToken = payload.fcmToken || currentUser.fcmToken;
  if (!targetToken) {
    throw new BadRequestError(
      'No FCM token found. Please provide fcmToken or update your account token first.'
    );
  }

  const result = await sendPushNotificationToToken({
    fcmToken: targetToken,
    userId: currentUser._id,
    title: payload.title || 'Testora Notification',
    body: payload.body || 'This is a test notification from Testora!',
    data: {
      type: 'TEST_NOTIFICATION',
      sentAt: new Date().toISOString(),
    },
  });

  if (!result.success) {
    throw new BadRequestError(result.error || 'Failed to deliver push notification');
  }

  return result;
};

export const userService = {
  createAccount,
  choosePlan,
  getUserPlan,
  updateElectiveSubject,
  updateUserLanguage,
  updateUserProfileImage,
  removeUserProfileImage,
  updateUserProfile,
  getUserProfile,
  updateFcmToken,
  testPushNotification,
};
