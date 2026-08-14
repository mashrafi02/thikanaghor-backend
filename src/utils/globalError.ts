import { ERROR_DEFINITIONS, type ErrorCode, type ParamsFor } from './errorCodes.js';

/**
 * An error the application raised on purpose.
 *
 * `isOperational` is the important flag: it separates "the caller did something we
 * anticipated" (send it to the client) from "our code broke" (log it, send a generic
 * 500). Anything thrown that is *not* a GlobalError is treated as the latter by
 * error.controller.ts.
 *
 * `code` is the stable, machine-readable identity of the failure. The frontend
 * translates it; `message` is the English fallback for logs and untranslated clients.
 */
export class GlobalError extends Error {
  readonly statusCode: number;
  readonly status: 'fail' | 'error';
  readonly isOperational: boolean;
  readonly code: ErrorCode;
  /** Values for interpolating the translated message — word order differs between
   *  languages, so the client must build the sentence, not receive it pre-glued. */
  readonly params?: Record<string, unknown>;
  /** Field-level detail from Zod, keyed by field name. */
  readonly details?: Record<string, string[]>;

  constructor(
    code: ErrorCode,
    message: string,
    statusCode: number,
    options: { params?: Record<string, unknown>; details?: Record<string, string[]> } = {},
  ) {
    super(message);

    this.name = 'GlobalError';
    this.code = code;
    this.statusCode = statusCode;
    this.status = statusCode >= 400 && statusCode <= 499 ? 'fail' : 'error';
    this.isOperational = true;
    if (options.params) this.params = options.params;
    if (options.details) this.details = options.details;

    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Builds a GlobalError from the registry.
 *
 * The status and English message come from the code's definition, so a given failure
 * cannot end up as a 400 in one module and a 409 in another. Params are typed per code:
 * omitting a required one is a compile error, not a `[object Object]` in production.
 *
 *     throw appError('PROPERTY_NOT_FOUND');
 *     throw appError('INQUIRY_DUPLICATE', { buyerName: buyer.name });
 */
export function appError<C extends ErrorCode>(
  ...args: ParamsFor<C> extends void
    ? [code: C, options?: { details?: Record<string, string[]> }]
    : [code: C, params: ParamsFor<C>, options?: { details?: Record<string, string[]> }]
): GlobalError {
  const [code, second, third] = args as [
    C,
    (ParamsFor<C> | { details?: Record<string, string[]> })?,
    { details?: Record<string, string[]> }?,
  ];

  const definition = ERROR_DEFINITIONS[code];
  const needsParams = definition.message.length > 0;

  const params = needsParams ? (second as Record<string, unknown>) : undefined;
  const options =
    (needsParams ? third : (second as { details?: Record<string, string[]> })) ?? {};

  const message = (definition.message as (p: unknown) => string)(params);

  return new GlobalError(code, message, definition.status, {
    ...(params && { params }),
    ...(options.details && { details: options.details }),
  });
}

/** Type guard used by the error controller and by tests. */
export function isGlobalError(error: unknown): error is GlobalError {
  return error instanceof GlobalError;
}
