import { Router } from 'express';
import authMiddleware from '../../middlewares/auth.middleware';
import { validateRequest } from '../../middlewares/request.validator';
import { USER_ROLE } from '../user/user.constant';
import { ContentController } from './content.controller';
import { contentZodValidation } from './content.zod';


const contentRouter = Router();

contentRouter.post(
  '/create-or-update',
  authMiddleware(USER_ROLE.ADMIN, USER_ROLE.SUPER_ADMIN),
  validateRequest({
    body: contentZodValidation.createOrUpdatePageSchema,
  }),
  ContentController.createContentOrUpdate,
);

// getAllContent (Public - no auth required)
contentRouter.get('/retrieve', ContentController.getAllContent);

// getContentByType (Public - no auth required for privacy-policy, terms-and-condition, about-us, etc.)
contentRouter.get('/retrieve/:type', ContentController.getContentByType);

export default contentRouter;
