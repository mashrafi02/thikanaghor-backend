import type { RequestHandler } from 'express';
import { appError } from '../utils/globalError.js';

/**
 * Terminal middleware for unmatched routes.
 *
 * Registered after every route so anything reaching it is genuinely unrouted. Passing
 * a GlobalError to `next` keeps 404s in the same response envelope as every other
 * error, instead of Express's default HTML page.
 */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(appError('ROUTE_NOT_FOUND', { method: req.method, path: req.originalUrl }));
};
