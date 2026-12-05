
import { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import logger from '../../config/logger';
import { CustomError } from '../errors/request/customError';
import { handleCastError, handleDuplicateError, handleMongooseError, handleZodError, TZodIssueInfo } from '../errors/validation/validationError';

export interface IGenericErrorResponse {
  statusCode: number;
  success: boolean;
  status: string;
  errorCode?: string;
  message: string;
  errors?: Record<string, string>;
  limit?: number;
  [key: string]: any;
}

const VALIDATION_SQ_MAP: Record<string, string> = {
  'please provide a valid email address': 'Ju lutemi vendosni një adresë email të vlefshme',
  'invalid email': 'Email i pavlefshëm',
  'invalid email format': 'Formati i email-it është i pavlefshëm',
  'email address is required': 'Adresa e email-it është e detyrueshme',
  'email is required': 'Email-i është i detyrueshëm',
  'email cannot be null': 'Email-i nuk mund të jetë bosh',
  'email must be text': 'Email-i duhet të jetë tekst',
  'password is required': 'Fjalëkalimi është i detyrueshëm',
  'password must be at least 6 characters long': 'Fjalëkalimi duhet të ketë të paktën 6 karaktere',
  'password must be at least 8 characters long': 'Fjalëkalimi duhet të ketë të paktën 8 karaktere',
  'otp must be exactly 6 digits': 'Kodi OTP duhet të ketë saktësisht 6 shifra',
  'full name is required': 'Emri i plotë është i detyrueshëm',
  'first name is required': 'Emri është i detyrueshëm',
  'last name is required': 'Mbiemri është i detyrueshëm',
  'required': 'Kjo fushë është e detyrueshme',
  'duration must be a positive whole number': 'Kohëzgjatja duhet të jetë një numër i plotë pozitiv',
  'duration minutes must be a number': 'Minutat e kohëzgjatjes duhet të jenë numër',
  'invalid json string provided in `data` field!': 'Tekst JSON i pavlefshëm në fushën `data`!',
};

const translateValidationMessageToSq = (raw: string): string => {
  const trimmed = (raw || '').trim();
  const lower = trimmed.toLowerCase();
  if (VALIDATION_SQ_MAP[lower]) {
    return VALIDATION_SQ_MAP[lower];
  }
  const minCharMatch = trimmed.match(/at least (\d+) character/i);
  if (minCharMatch) {
    return `Duhet të ketë të paktën ${minCharMatch[1]} karaktere`;
  }
  const maxCharMatch = trimmed.match(/at most (\d+) character/i);
  if (maxCharMatch) {
    return `Duhet të ketë më së shumti ${maxCharMatch[1]} karaktere`;
  }
  if (lower.startsWith('expected ') && lower.includes('received ')) {
    return 'Tipi i të dhënave është i pavlefshëm';
  }
  if (lower.startsWith('invalid enum value') || lower.startsWith('invalid option')) {
    return 'Vlerë e pavlefshme e zgjedhur';
  }
  if (lower.includes('is required')) {
    return 'Kjo fushë është e detyrueshme';
  }
  return raw;
};

/**
 * Albanian fallback built from the Zod issue type, used when a message has no
 * entry in the map above. Every Zod error is therefore returned in Albanian,
 * even for custom English messages written in the schemas.
 */
const translateZodIssueToSq = (raw: string, issue: TZodIssueInfo): string => {
  const lower = (raw || '').toLowerCase();
  const origin = issue.origin;
  switch (issue.code) {
    case 'invalid_type':
      return lower.includes('received undefined') || lower.includes('required')
        ? 'Kjo fushë është e detyrueshme'
        : 'Tipi i të dhënave është i pavlefshëm';
    case 'too_small':
      if (origin === 'string' && issue.minimum !== undefined)
        return `Duhet të ketë të paktën ${issue.minimum} karaktere`;
      if (origin === 'array' && issue.minimum !== undefined)
        return `Zgjidhni të paktën ${issue.minimum}`;
      if (issue.minimum !== undefined) return `Vlera duhet të jetë të paktën ${issue.minimum}`;
      return 'Vlera është shumë e vogël';
    case 'too_big':
      if (origin === 'string' && issue.maximum !== undefined)
        return `Duhet të ketë më së shumti ${issue.maximum} karaktere`;
      if (origin === 'array' && issue.maximum !== undefined)
        return `Zgjidhni më së shumti ${issue.maximum}`;
      if (issue.maximum !== undefined) return `Vlera duhet të jetë më së shumti ${issue.maximum}`;
      return 'Vlera është shumë e madhe';
    case 'invalid_format':
    case 'invalid_string':
      return issue.format === 'email' ? 'Email i pavlefshëm' : 'Formati është i pavlefshëm';
    case 'invalid_value':
    case 'invalid_enum_value':
    case 'invalid_literal':
      return 'Vlerë e pavlefshme e zgjedhur';
    case 'unrecognized_keys':
      return `Këto fusha nuk lejohen: ${(issue.keys || []).join(', ')}`;
    default:
      return 'Të dhënat e dhëna janë të pavlefshme';
  }
};

const TOP_LEVEL_SQ: Record<string, string> = {
  'mongoose validation error': 'Validimi dështoi',
  'invalid mongodb objectid': 'ID e pavlefshme',
  'duplicate key error': 'Kjo vlerë ekziston tashmë',
};

/** Normalizes any language hint ("sq", "sq-AL", "al", "albanian", "en-US", "english") to "sq" | "en". */
const normalizeLang = (value?: unknown): 'sq' | 'en' | undefined => {
  if (typeof value !== 'string') return undefined;
  const l = value.toLowerCase().trim();
  if (!l) return undefined;
  if (l.startsWith('sq') || l.startsWith('al')) return 'sq';
  if (l.startsWith('en')) return 'en';
  return undefined;
};

const resolveErrorCodeAndLocalization = (
  statusCode: number,
  message: string,
  lang?: string
): { errorCode: string; localizedMessage: string } => {
  const lower = (message || '').toLowerCase();
  const isSq = lang === 'albanian' || lang === 'sq' || lang === 'al';

  if (lower.includes('validation failed')) {
    return {
      errorCode: 'VALIDATION_ERROR',
      localizedMessage: isSq ? 'Validimi dështoi' : message,
    };
  }
  if (lower.includes('many active quiz sessions')) {
    return {
      errorCode: 'SESSION_LIMIT_REACHED',
      localizedMessage: isSq
        ? 'Ke arritur numrin maksimal të kuizeve aktive. Ju lutemi përfundo ose fshi një kuiz të papërfunduar.'
        : message,
    };
  }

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
      ...(err.errors ? { errors: err.errors } : {}),
      ...(err.meta || {}),
    };
  } else {
    customError = {
      statusCode: 500,
      success: false,
      status: 'failed',
      message: err?.message || 'Internal Server Error',
    };
  }

  // Language the app asked for on this request wins (it sends Accept-Language: sq|en
  // on every call, also before login); the saved profile language is the fallback.
  const reqLang =
    normalizeLang(req.headers['x-language']) ??
    normalizeLang(req.query?.lang) ??
    normalizeLang(req.headers['accept-language']) ??
    normalizeLang(req.body?.language) ??
    normalizeLang((req as any).user?.language);

  const zodIssues = customError.zodIssues as Record<string, TZodIssueInfo> | undefined;
  delete customError.zodIssues; // internal only, never sent to the client

  const { errorCode, localizedMessage } = resolveErrorCodeAndLocalization(
    customError.statusCode,
    customError.message,
    reqLang
  );
  customError.errorCode = customError.errorCode || errorCode;
  customError.message =
    reqLang === 'sq' && TOP_LEVEL_SQ[(customError.message || '').toLowerCase()]
      ? TOP_LEVEL_SQ[customError.message.toLowerCase()]
      : localizedMessage;

  if (reqLang === 'sq' && customError.errors) {
    const localizedErrors: Record<string, string> = {};
    for (const [k, v] of Object.entries(customError.errors)) {
      const mapped = translateValidationMessageToSq(v || '');
      const issue = zodIssues?.[k];
      // Not in the map (still the original English) → translate by Zod issue type
      localizedErrors[k] = mapped === v && issue ? translateZodIssueToSq(v || '', issue) : mapped;
    }
    customError.errors = localizedErrors;
  }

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
