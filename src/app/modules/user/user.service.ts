import { Types } from 'mongoose';
import { randomUserImage } from '../../../utilities/randomUserImage';
import { deleteImageFromCloudinary } from '../../cloudinary/deleteImageFromCloudinary';
import { uploadToCloudinary } from '../../cloudinary/uploadImageToCLoudinary';
import { BadRequestError } from '../../errors/request/apiError';
import { getUserEntitlements } from '../../../helpers/entitlements';

import { sendVerificationOtp } from '../auth/auth.utils';
import { USER_ROLE, USER_STATUS } from './user.constant';
import { IUser, TProfileImage } from './user.interface';
import User from './user.model';
import Faculty from '../faculty/faculty.model';
import { sendPushNotificationToToken } from '../../../helpers/firebaseNotification';
import { TRegistrationPayload, TUserLanguagePayload, TUserProfileUpdatePayload } from './user.validations';

// create account
const createAccount = async (payload: TRegistrationPayload) => {
  const existingUser = await User.findOne({ email: payload.email }).select('+password');

  if (existingUser) {
    if (existingUser.deletedAt) {
      // Restore user
      existingUser.deletedAt = null;
      existingUser.status = USER_STATUS.ACTIVE;
      existingUser.password = payload.password;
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
    fcmToken: payload.fcmToken || null,
    avatar: randomUserImage(),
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
    await deleteImageFromCloudinary(newProfileImageUrl);
    throw error;
  }

  // Now safely delete the OLD image
  if (oldAvatarUrl) {
    await deleteImageFromCloudinary(oldAvatarUrl);
  }

  return { avatar: newProfileImageUrl };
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
  console.log({ payload })
  const result = await User.findByIdAndUpdate(
    user._id,
    { $set: payload },
    { new: true }
  );
  return {
    fullName: result?.fullName,
    email: result?.email,
    city: result?.city,
    avatar: result?.avatar,
    plan: result?.plan,

  };
};

const getUserProfile = async (user: IUser) => {
  const entitlements = await getUserEntitlements(user);

  return {
    fullName: user.fullName,
    email: user.email,
    city: user.city,
    avatar: user.avatar,
    plan: user.plan || null,
    language: user.language,
    planStatus: entitlements.planStatus,
    purchasedPlans: entitlements.purchasedPlans,
    purchasedFaculties: entitlements.purchasedFaculties,
    subscriptionExpiresAt: entitlements.subscriptionExpiresAt,
  };
};

const choosePlan = async (user: IUser, payload: { plan: string, faculty?: string }) => {
  user.plan = payload.plan;
  if (payload.plan === 'provime' && payload.faculty) {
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
    user.faculty = facultyDoc.name;
    // Note: choosePlan is only selecting the target browsing category/faculty.
    // It does NOT purchase the faculty (purchasedFaculties is only updated upon successful payment verification).
  } else if (payload.plan !== 'provime') {
    user.faculty = undefined;
  }
  await user.save();
  return null;
};


const getUserPlan = async (user: IUser) => {
  let faculty = null;
  if (user.plan === 'provime') {
    faculty = user.faculty ? user.faculty : null;
  }
  return {
    plan: user.plan ? user.plan : null,
    faculty: faculty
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
  updateUserLanguage,
  updateUserProfileImage,
  updateUserProfile,
  getUserProfile,
  updateFcmToken,
  testPushNotification,
};
