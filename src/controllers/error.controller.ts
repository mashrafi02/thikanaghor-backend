import { Prisma } from '@prisma/client';
import type { ErrorRequestHandler, Request, Response } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { appError, type GlobalError, isGlobalError } from '../utils/globalError.js';
import { logger } from '../utils/logger.js';

/**
 * The global error handler — the last middleware in the chain.
 *
 * Two jobs. First, translate the errors our dependencies throw (Zod, Prisma,
 * body-parser) into GlobalErrors with a sensible status and a message safe to show a
 * user. Second, decide how much to reveal: everything in development, only
 * operational messages in production.
 *
 * The rule that matters: an error we did not anticipate is never described to the
 * client. Its details go to the log, and the client gets a generic 500.
 */

// ── translators ──────────────────────────────────────────────────────────────

/** Zod → 400 with per-field messages, so the frontend can mark the bad inputs. */
function handleZodError(error: ZodError): GlobalError {
  const details: Record<string, string[]> = {};

  for (const issue of error.issues) {
    // Drop the leading "body"/"query"/"params" segment the validate middleware adds —
    // the client thinks in field names, not request sections.
    const path = issue.path.slice(1).join('.') || issue.path.join('.') || '_';
    (details[path] ??= []).push(issue.message);
  }

  const summary = Object.entries(details)
    .map(([field, messages]) => `${field}: ${messages.join(', ')}`)
    .join('; ');

  // The summary is the English fallback; `details` is what the client actually renders,
  // field by field, in the user's language.
  return appError('VALIDATION_FAILED', { summary }, { details });
}

/** Prisma's documented error codes. Anything unlisted falls through to a 500. */
function handlePrismaKnownError(
  error: Prisma.PrismaClientKnownRequestError,
): GlobalError | null {
  const target = Array.isArray(error.meta?.['target'])
    ? (error.meta['target'] as string[]).join(', ')
    : undefined;

  switch (error.code) {
    case 'P2002':
      return appError('DUPLICATE_RECORD', target ? { field: target } : {});
    case 'P2025':
      return appError('RECORD_NOT_FOUND');
    case 'P2003':
      return appError('REFERENCE_NOT_FOUND');
    case 'P2000':
      return appError('VALUE_TOO_LONG', target ? { field: target } : {});
    case 'P2011':
      return appError('FIELD_REQUIRED', target ? { field: target } : {});
    case 'P2014':
      return appError('RECORD_IN_USE');
    default:
      // Unmapped Prisma codes are a bug in our query, not bad user input.
      return null;
  }
}

/** Malformed query shape — always our bug, but a 400 avoids implying a server fault. */
function handlePrismaValidationError(): GlobalError {
  return appError('INVALID_INPUT');
}

/** body-parser failures arrive as plain Errors with a `type` property. */
interface BodyParserError extends Error {
  type?: string;
  status?: number;
}

function handleBodyParserError(error: BodyParserError): GlobalError | null {
  switch (error.type) {
    case 'entity.parse.failed':
      return appError('BODY_INVALID_JSON');
    case 'entity.too.large':
      return appError('BODY_TOO_LARGE');
    case 'encoding.unsupported':
      return appError('BODY_UNSUPPORTED_ENCODING');
    default:
      return null;
  }
}

/**
 * Maps any thrown value to a GlobalError. Returns the original untouched if it is
 * already one, and `null` when nothing recognised it — which the caller treats as a
 * programming error.
 */
function normalize(error: unknown): GlobalError | null {
  if (isGlobalError(error)) return error;
  if (error instanceof ZodError) return handleZodError(error);
  if (error instanceof Prisma.PrismaClientKnownRequestError)
    return handlePrismaKnownError(error);
  if (error instanceof Prisma.PrismaClientValidationError)
    return handlePrismaValidationError();

  if (error instanceof Error && 'type' in error) {
    return handleBodyParserError(error as BodyParserError);
  }

  return null;
}

// ── responders ───────────────────────────────────────────────────────────────

function sendDevError(
  req: Request,
  res: Response,
  error: GlobalError,
  original: unknown,
): void {
  res.status(error.statusCode).json({
    status: error.status,
    statusCode: error.statusCode,
    code: error.code,
    message: error.message,
    ...(error.params && { params: error.params }),
    ...(error.details && { details: error.details }),
    requestId: req.id,
    stack: error.stack,
    originalError:
      original instanceof Error
        ? { name: original.name, message: original.message }
        : String(original),
  });
}

function sendProdError(req: Request, res: Response, error: GlobalError): void {
  res.status(error.statusCode).json({
    status: error.status,
    statusCode: error.statusCode,
    // The stable identity of the failure. The client translates this; `message` is the
    // English fallback for logs and any client without a translation.
    code: error.code,
    message: error.message,
    ...(error.params && { params: error.params }),
    ...(error.details && { details: error.details }),
    requestId: req.id,
  });
}

// ── the middleware ───────────────────────────────────────────────────────────

export const globalErrorHandler: ErrorRequestHandler = (err, req, res, next) => {
  // If headers are already sent the response is mid-flight; Express's default
  // handler is the only thing that can close it cleanly.
  if (res.headersSent) {
    next(err);
    return;
  }

  const normalized = normalize(err);
  const isProgrammingError = normalized === null;

  const error = normalized ?? appError('INTERNAL');

  // Log level tracks severity: unexpected failures and 5xx are errors worth waking
  // up for, 4xx are routine and logged at debug so they do not drown the signal.
  if (isProgrammingError || error.statusCode >= 500) {
    logger.error(
      {
        requestId: req.id,
        method: req.method,
        url: req.originalUrl,
        statusCode: error.statusCode,
        err,
      },
      isProgrammingError ? 'Unhandled error' : 'Server error',
    );
  } else {
    logger.debug(
      {
        requestId: req.id,
        method: req.method,
        url: req.originalUrl,
        statusCode: error.statusCode,
        message: error.message,
      },
      'Request failed',
    );
  }

  if (env.isProd) {
    sendProdError(req, res, error);
  } else {
    sendDevError(req, res, error, err);
  }
};
