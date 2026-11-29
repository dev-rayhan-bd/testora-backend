
import { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import logger from '../../config/logger';
import { CustomError } from '../errors/request/customError';
import { handleCastError, handleDuplicateError, handleMongooseError, handleZodError } from '../errors/validation/validationError';

export interface IGenericErrorResponse {
  statusCode: number;
  success: boolean;
  status: string;
  errorCode?: string;
  message: string;
}

const resolveErrorCodeAndLocalization = (
  statusCode: number,
  message: string,
  lang?: string
): { errorCode: string; localizedMessage: string } => {
  const lower = (message || '').toLowerCase();
  const isSq = lang === 'albanian' || lang === 'sq';

  if (lower.includes("password didn't match") || lower.includes('user not found with this email') || lower.includes('invalid credentials')) {
    return {
      errorCode: 'INVALID_CREDENTIALS',
      localizedMessage: isSq ? 'Email-i ose fjalëkalimi është i pasaktë.' : message,
    };
  }
  if (lower.includes('not verified') || lower.includes('verify your email')) {
    return {
      errorCode: 'EMAIL_NOT_VERIFIED',
      localizedMessage: isSq ? 'Llogaria juaj nuk është verifikuar. Ju lutemi verifikoni email-in tuaj.' : message,
    };
  }
  if (lower.includes('already exists')) {
    return {
      errorCode: 'ACCOUNT_EXISTS',
      localizedMessage: isSq ? 'Një llogari me këtë email ekziston tashmë.' : message,
    };
  }
  if (lower.includes('upgrade your plan')) {
    return {
      errorCode: 'UPGRADE_REQUIRED',
      localizedMessage: isSq ? 'Përmirësoni planin tuaj për të aksesuar këtë përmbajtje.' : message,
    };
  }
  if (lower.includes('otp is incorrect') || lower.includes('otp not found') || lower.includes('otp expired')) {
    return {
      errorCode: 'INVALID_OTP',
      localizedMessage: isSq ? 'Kodi OTP është i pasaktë ose ka skaduar.' : message,
    };
  }
  if (lower.includes('quiz_expired')) {
    return {
      errorCode: 'QUIZ_EXPIRED',
      localizedMessage: isSq ? 'Koha e kuizit ka skaduar.' : message,
    };
  }
  if (statusCode === 404 || lower.includes('not found')) {
    return { errorCode: 'NOT_FOUND', localizedMessage: message };
  }
  if (statusCode === 401) {
    return { errorCode: 'UNAUTHORIZED', localizedMessage: message };
  }
  if (statusCode === 403) {
    return { errorCode: 'FORBIDDEN', localizedMessage: message };
  }
  if (statusCode === 400) {
    return { errorCode: 'BAD_REQUEST', localizedMessage: message };
  }
  return { errorCode: 'INTERNAL_ERROR', localizedMessage: message };
};

export const globalErrorHandler: ErrorRequestHandler = (err, req, res, next): void => {
  let customError: IGenericErrorResponse = {
    statusCode: 500,
    success: false,
    status: 'failed',
    message: 'Something went wrong!',
  };

  if (err instanceof ZodError) {
    customError = handleZodError(err);
  } else if (err.name === 'ValidationError') {
    customError = handleMongooseError(err);
  } else if (err.code === 11000) {
    customError = handleDuplicateError(err);
  } else if (err.name === 'CastError') {
    customError = handleCastError(err);
  } else if (err instanceof CustomError) {
    customError = {
      statusCode: err.statusCode,
      success: false,
      status: err.status || 'failed',
      message: err.message,
    };
  } else {
    customError = {
      statusCode: 500,
      success: false,
      status: 'failed',
      message: err?.message || 'Internal Server Error',
    };
  }

  const reqLang =
    (req as any).user?.language ||
    (req.query?.lang as string) ||
    (req.headers['accept-language']?.toLowerCase().startsWith('sq') ? 'sq' : undefined);

  const { errorCode, localizedMessage } = resolveErrorCodeAndLocalization(
    customError.statusCode,
    customError.message,
    reqLang
  );
  customError.errorCode = customError.errorCode || errorCode;
  customError.message = localizedMessage;

  if (process.env.NODE_ENV === 'production') {
    logger.error({
      message: customError.message,
      statusCode: customError.statusCode,
      method: req.method,
      path: req.originalUrl,
      ip: req.ip,
    });

    res.status(customError.statusCode).json(customError);
    return;
  }

  res.status(customError.statusCode).json({
    ...customError,
  });
  return;
};
