import { Router } from 'express';
import { notificationController } from './notification.controller';

const notificationRouter = Router();

/**
 * @route   POST /api/v1/notification/test-notification
 * @desc    Test push notification by token query parameter (?token=...) or body
 * @access  Public / Testing
 */
notificationRouter.post('/test-notification', notificationController.sendTestNotification);

export default notificationRouter;
