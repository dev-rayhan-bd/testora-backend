import { Router } from 'express';
import authMiddleware from '../../middlewares/auth.middleware';
import { validateRequest } from '../../middlewares/request.validator';
import { USER_ROLE } from './user.constant';
import { userController } from './user.controller';
import userValidationZodSchema from './user.validations';
import { uploadFile } from '../../../helpers/fileuploader';
import { validateFileSizes } from '../../middlewares/validateFileSize';
import { subscriptionController } from '../subscription/subscription.controller';
import subscriptionZodSchema from '../subscription/subscription.zod';

const userRouter = Router();

userRouter.post(
  '/create',
  validateRequest({
    body: userValidationZodSchema.createAuthSchema,
  }),
  userController.createAccountIntoDb,
);

userRouter.post(
  '/choose-plan',
  authMiddleware(USER_ROLE.STUDENT),
  userController.choosePlanIntoDb,
);

/**
 * @route   POST /api/v1/user/verify-subscription
 * @desc    Verify mobile in-app purchase with RevenueCat and upgrade user
 * @access  Authenticated Students & Admins
 */
userRouter.post(
  '/verify-subscription',
  authMiddleware(USER_ROLE.STUDENT, USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  validateRequest({
    body: subscriptionZodSchema.verifySubscriptionSchema,
  }),
  subscriptionController.verifySubscription,
);


userRouter.get(
  '/plan',
  authMiddleware(USER_ROLE.STUDENT),
  userController.getUserPlanIntoDb,
);

userRouter.patch(
  '/elective-subject',
  authMiddleware(USER_ROLE.STUDENT),
  userController.updateElectiveSubject,
);

userRouter.post(
  '/elective-subject',
  authMiddleware(USER_ROLE.STUDENT),
  userController.updateElectiveSubject,
);


userRouter.patch(
  '/update-profile',
  authMiddleware(USER_ROLE.STUDENT, USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  validateRequest({
    body: userValidationZodSchema.updateUserProfileSchema,
  }),
  userController.updateUserProfile,
);

userRouter.patch(
  '/update-language',
  authMiddleware(USER_ROLE.STUDENT),
  validateRequest({
    body: userValidationZodSchema.updateUserLanguageSchema,
  }),
  userController.changeLanguageIntoDb
);


userRouter.patch(
  '/update-profile-image',
  authMiddleware(USER_ROLE.STUDENT, USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  uploadFile(),
  validateFileSizes,
  userController.updateUserProfileImage,
);

userRouter.delete(
  '/profile-image',
  authMiddleware(USER_ROLE.STUDENT, USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  userController.removeUserProfileImage,
);

userRouter.delete(
  '/remove-profile-image',
  authMiddleware(USER_ROLE.STUDENT, USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  userController.removeUserProfileImage,
);

userRouter.get(
  '/get-profile',
  authMiddleware(USER_ROLE.STUDENT, USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  userController.getUserProfile,
);

userRouter.patch(
  '/fcm-token',
  authMiddleware(USER_ROLE.STUDENT, USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  validateRequest({
    body: userValidationZodSchema.updateFcmTokenSchema,
  }),
  userController.updateFcmToken,
);

userRouter.post(
  '/test-push-notification',
  authMiddleware(USER_ROLE.STUDENT, USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  validateRequest({
    body: userValidationZodSchema.testPushNotificationSchema,
  }),
  userController.testPushNotification,
);

export default userRouter;
