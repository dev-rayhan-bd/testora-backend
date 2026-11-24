import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import asyncHandler from '../../../shared/asynchandler';
import sendResponse from '../../../shared/sendResponse';
import { sendPushNotificationToToken } from '../../../helpers/firebaseNotification';
import { BadRequestError } from '../../errors/request/apiError';

/**
 * Test push notification endpoint
 * Accepts token from query (?token=... or ?fcmToken=...) or from body ({ token: "..." } or { fcmToken: "..." })
 */
const sendTestNotification = asyncHandler(async (req: Request, res: Response) => {
  const token =
    (req.query.token as string) ||
    (req.query.fcmToken as string) ||
    req.body?.token ||
    req.body?.fcmToken;

  if (!token || typeof token !== 'string' || token.trim().length === 0) {
    throw new BadRequestError(
      'FCM token is required! Provide it as ?token=... in the URL query or in the JSON body.'
    );
  }

  const title =
    (req.query.title as string) ||
    req.body?.title ||
    'Test Notification';

  const body =
    (req.query.body as string) ||
    (req.query.message as string) ||
    req.body?.body ||
    req.body?.message ||
    'Hello! This is a test push notification from Testora.';

  const result = await sendPushNotificationToToken({
    fcmToken: token.trim(),
    title,
    body,
    data: {
      type: 'TEST_NOTIFICATION',
      sentAt: new Date().toISOString(),
      ...(req.body?.data || {}),
    },
  });

  if (!result.success) {
    throw new BadRequestError(
      result.error || 'Failed to send test push notification. Check if the token is valid.'
    );
  }

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Test notification sent successfully!',
    data: {
      messageId: result.messageId,
      token: token.trim(),
      title,
      body,
    },
  });
});

export const notificationController = {
  sendTestNotification,
};
