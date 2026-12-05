export class CustomError extends Error {
  statusCode: number;
  success: boolean;
  status: string;
  errors?: Record<string, string>;
  meta?: Record<string, any>;
  constructor(
    message: string,
    statusCode: number,
    errors?: Record<string, string>,
    meta?: Record<string, any>
  ) {
    super(message);
    this.statusCode = statusCode;
    this.success = false;
    this.status = 'failed';
    this.errors = errors;
    this.meta = meta;
    // if (stack) {
    //   this.stack = stack;
    // } else {
    //   Error.captureStackTrace(this, this.constructor);
    // }
  }
}
