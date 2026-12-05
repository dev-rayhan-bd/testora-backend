import mongoose from 'mongoose';
import { ZodError } from 'zod';

export const handleMongooseError = (err: mongoose.Error.ValidationError) => {
  const errors: Record<string, string> = {};
  Object.values(err.errors).forEach((error) => {
    if (error.path && error.message) {
      errors[error.path] = error.message;
    }
  });
  return {
    statusCode: 400,
    message: 'Mongoose validation error',
    success: false,
    status: 'failed',
    errors,
  };
};

/** Minimal info about a Zod issue, kept so the error handler can localize any message. */
export type TZodIssueInfo = {
  code: string;
  origin?: string;
  format?: string;
  minimum?: number;
  maximum?: number;
  keys?: string[];
};

export const handleZodError = (err: ZodError) => {
  const errors: Record<string, string> = {};
  const issueInfo: Record<string, TZodIssueInfo> = {};

  err.issues.forEach((issue) => {
    const raw = issue as any;
    const info: TZodIssueInfo = {
      code: issue.code,
      origin: raw.origin ?? raw.type,
      format: raw.format ?? raw.validation,
      minimum: raw.minimum !== undefined ? Number(raw.minimum) : undefined,
      maximum: raw.maximum !== undefined ? Number(raw.maximum) : undefined,
      keys: raw.keys,
    };
    if (issue.code === 'unrecognized_keys') {
      const keyList = raw.keys.join(', ');
      errors['unknownFields'] = `These fields are not allowed: ${keyList}`;
      issueInfo['unknownFields'] = info;
    } else {
      const path = issue.path.join('.');
      errors[path] = issue.message;
      issueInfo[path] = info;
    }
  });

  return {
    statusCode: 400,
    message: 'Validation failed',
    success: false,
    status: 'failed',
    errors,
    zodIssues: issueInfo,
  };
};


export const handleCastError = (err: mongoose.Error.CastError) => {
  const errors: Record<string, string> = {};

  if (err.path && err.message) {
    errors[err.path] = err.message;
  }

  return {
    statusCode: 400,
    message: 'Invalid MongoDB ObjectId',
    success: false,
    status: 'failed',
    errors,
  };
};

export const handleDuplicateError = (err: any) => {
  const errors: Record<string, string> = {};

  if (err.keyValue) {
    Object.entries(err.keyValue).forEach(([key, value]) => {
      errors[key] = `${value} already exists`;
    });
  }

  return {
    statusCode: 400,
    message: 'Duplicate key error',
    success: false,
    status: 'failed',
    errors,
  };
};
