import admin from 'firebase-admin';
import fs from 'fs';
import path from 'path';
import logger from '../config/logger';
import User from '../app/modules/user/user.model';
import { Types } from 'mongoose';

let isFirebaseInitialized = false;

/**
 * Initialize Firebase Admin SDK safely using firebase-config.json
 */
export const initFirebase = (): typeof admin | null => {
  if (isFirebaseInitialized || admin.apps.length > 0) {
    return admin;
  }

  try {
    const configPath =
      process.env.FIREBASE_CONFIG_PATH ||
      path.join(process.cwd(), 'firebase-config.json');

    if (!fs.existsSync(configPath)) {
      logger.warn(
        `Firebase config file not found at ${configPath}. Push notifications will be disabled.`
      );
      return null;
    }

    const fileContent = fs.readFileSync(configPath, 'utf-8');
    const serviceAccount = JSON.parse(fileContent);

    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });

    isFirebaseInitialized = true;
    logger.info('Firebase Admin SDK initialized successfully.');
    return admin;
  } catch (error) {
    logger.error('Failed to initialize Firebase Admin SDK:', error);
    return null;
  }
};

export interface IPushNotificationPayload {
  title: string;
  body: string;
  titleSq?: string;
  bodySq?: string;
  data?: Record<string, string>;
  imageUrl?: string;
}

export interface ISendToTokenOptions extends IPushNotificationPayload {
  fcmToken: string;
  userId?: string | Types.ObjectId;
}

export interface ISendToUserOptions extends IPushNotificationPayload {
  userId: string | Types.ObjectId;
}

export interface ISendToMultipleTokensOptions extends IPushNotificationPayload {
  fcmTokens: string[];
}

export interface ISendToTopicOptions extends IPushNotificationPayload {
  topic: string;
}

/**
 * Handle invalid or expired token cleanup
 */
const handleInvalidToken = async (
  token: string,
  userId?: string | Types.ObjectId
) => {
  try {
    if (userId) {
      await User.findByIdAndUpdate(userId, { fcmToken: null });
      logger.info(`Cleared invalid FCM token for user: ${userId}`);
    } else {
      await User.updateMany({ fcmToken: token }, { fcmToken: null });
      logger.info(`Cleared invalid FCM token from matching users.`);
    }
  } catch (err) {
    logger.error('Error removing invalid FCM token:', err);
  }
};

/**
 * Send push notification to a single FCM device token
 */
export const sendPushNotificationToToken = async ({
  fcmToken,
  title,
  body,
  data,
  imageUrl,
  userId,
}: ISendToTokenOptions): Promise<{ success: boolean; messageId?: string; error?: string }> => {
  const firebase = initFirebase();
  if (!firebase) {
    logger.warn('Push notification skipped: Firebase is not initialized.');
    return { success: false, error: 'Firebase not initialized' };
  }

  if (!fcmToken || typeof fcmToken !== 'string' || fcmToken.trim().length === 0) {
    return { success: false, error: 'Empty or invalid FCM token' };
  }

  const message: admin.messaging.Message = {
    token: fcmToken.trim(),
    notification: {
      title,
      body,
      ...(imageUrl ? { imageUrl } : {}),
    },
    data: data ? sanitizeData(data) : {},
    android: {
      priority: 'high',
      notification: {
        sound: 'default',
        channelId: 'default',
      },
    },
    apns: {
      payload: {
        aps: {
          sound: 'default',
          badge: 1,
        },
      },
    },
  };

  try {
    const response = await firebase.messaging().send(message);
    logger.info(`Push notification sent successfully to token. MessageId: ${response}`);
    return { success: true, messageId: response };
  } catch (error: any) {
    logger.error(`Error sending push notification to token: ${error?.message || error}`);

    // If token is invalid or unregistered, clean it up from DB
    if (
      error?.code === 'messaging/invalid-registration-token' ||
      error?.code === 'messaging/registration-token-not-registered'
    ) {
      await handleInvalidToken(fcmToken, userId);
    }

    return { success: false, error: error?.message || 'Failed to send notification' };
  }
};

/**
 * Send push notification to a user by their User ID
 */
export const sendPushNotificationToUser = async ({
  userId,
  title,
  body,
  titleSq,
  bodySq,
  data,
  imageUrl,
}: ISendToUserOptions): Promise<{ success: boolean; messageId?: string; error?: string }> => {
  const user = await User.findById(userId).select('fcmToken language');
  if (!user || !user.fcmToken) {
    logger.warn(`Push notification skipped: User ${userId} has no registered FCM token.`);
    return { success: false, error: 'User does not have an active FCM token' };
  }

  const isSq = user.language === 'albanian';
  const localizedTitle = isSq && titleSq ? titleSq : title;
  const localizedBody = isSq && bodySq ? bodySq : body;

  return await sendPushNotificationToToken({
    fcmToken: user.fcmToken,
    userId: user._id,
    title: localizedTitle,
    body: localizedBody,
    data,
    imageUrl,
  });
};

/**
 * Send push notification to multiple FCM tokens (batch multicast)
 */
export const sendPushNotificationToMultipleTokens = async ({
  fcmTokens,
  title,
  body,
  data,
  imageUrl,
}: ISendToMultipleTokensOptions): Promise<{
  successCount: number;
  failureCount: number;
}> => {
  const firebase = initFirebase();
  if (!firebase) {
    logger.warn('Push notification skipped: Firebase is not initialized.');
    return { successCount: 0, failureCount: fcmTokens.length };
  }

  const validTokens = fcmTokens.filter(
    (t) => typeof t === 'string' && t.trim().length > 0
  );

  if (validTokens.length === 0) {
    return { successCount: 0, failureCount: 0 };
  }

  const message: admin.messaging.MulticastMessage = {
    tokens: validTokens,
    notification: {
      title,
      body,
      ...(imageUrl ? { imageUrl } : {}),
    },
    data: data ? sanitizeData(data) : {},
    android: {
      priority: 'high',
      notification: {
        sound: 'default',
        channelId: 'default',
      },
    },
    apns: {
      payload: {
        aps: {
          sound: 'default',
          badge: 1,
        },
      },
    },
  };

  try {
    const response = await firebase.messaging().sendEachForMulticast(message);
    logger.info(
      `Multicast push sent: ${response.successCount} succeeded, ${response.failureCount} failed.`
    );

    // Clean up failed invalid tokens
    if (response.failureCount > 0) {
      const tokensToClean: string[] = [];
      response.responses.forEach((resp, idx) => {
        if (!resp.success && resp.error) {
          const code = resp.error.code;
          if (
            code === 'messaging/invalid-registration-token' ||
            code === 'messaging/registration-token-not-registered'
          ) {
            tokensToClean.push(validTokens[idx]);
          }
        }
      });

      if (tokensToClean.length > 0) {
        await User.updateMany({ fcmToken: { $in: tokensToClean } }, { fcmToken: null });
        logger.info(`Cleaned up ${tokensToClean.length} expired FCM tokens.`);
      }
    }

    return {
      successCount: response.successCount,
      failureCount: response.failureCount,
    };
  } catch (error) {
    logger.error('Error sending multicast push notification:', error);
    return { successCount: 0, failureCount: validTokens.length };
  }
};

/**
 * Send push notification to a Firebase Topic
 */
export const sendPushNotificationToTopic = async ({
  topic,
  title,
  body,
  data,
  imageUrl,
}: ISendToTopicOptions): Promise<{ success: boolean; messageId?: string; error?: string }> => {
  const firebase = initFirebase();
  if (!firebase) {
    return { success: false, error: 'Firebase not initialized' };
  }

  const message: admin.messaging.Message = {
    topic,
    notification: {
      title,
      body,
      ...(imageUrl ? { imageUrl } : {}),
    },
    data: data ? sanitizeData(data) : {},
    android: {
      priority: 'high',
      notification: {
        sound: 'default',
        channelId: 'default',
      },
    },
    apns: {
      payload: {
        aps: {
          sound: 'default',
          badge: 1,
        },
      },
    },
  };

  try {
    const response = await firebase.messaging().send(message);
    logger.info(`Push notification sent to topic "${topic}". MessageId: ${response}`);
    return { success: true, messageId: response };
  } catch (error: any) {
    logger.error(`Error sending push notification to topic "${topic}":`, error);
    return { success: false, error: error?.message || 'Failed to send topic notification' };
  }
};

/**
 * Ensure all data payload values are strings (Firebase requirement)
 */
const sanitizeData = (data: Record<string, any>): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined && value !== null) {
      result[key] = typeof value === 'string' ? value : JSON.stringify(value);
    }
  }
  return result;
};
