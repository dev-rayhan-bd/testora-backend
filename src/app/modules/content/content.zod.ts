import { z } from 'zod';
import { CONTENT, TContent } from './content.constant';

const createOrUpdatePageSchema = z.object({
  type: z.enum(Object.values(CONTENT) as [TContent, ...TContent[]], {
    error: (issue) => {
        if (issue.input === undefined) return 'Content Type is required';
        if (typeof issue.input !== 'string') return 'Content Type must be a string';
      },
  }),
  title: z.string().min(3, 'Title must be at least 3 characters long').optional(),
  titleInEnglish: z.string().optional(),
  titleInAlbanian: z.string().optional(),
  content: z.string().min(10, 'Content must be at least 10 characters long').optional(),
  contentInEnglish: z.string().optional(),
  contentInAlbanian: z.string().optional(),
}).refine((data) => Boolean(data.content || data.contentInEnglish || data.contentInAlbanian), {
  message: 'Content is required',
  path: ['content'],
});

export const contentZodValidation = {
  createOrUpdatePageSchema,
};
