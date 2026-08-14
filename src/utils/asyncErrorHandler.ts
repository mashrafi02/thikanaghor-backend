import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Wraps an async route handler so a rejected promise reaches Express's error
 * pipeline instead of becoming an unhandled rejection.
 *
 * Express 4 does not await handlers, so without this a `throw` inside an async
 * controller silently hangs the request until the client times out. Every controller
 * in this codebase is wrapped.
 *
 *   export const createProperty = asyncErrorHandler(async (req, res, next) => { ... });
 */
export const asyncErrorHandler =
  <Req extends Request = Request>(
    fn: (req: Req, res: Response, next: NextFunction) => Promise<unknown>,
  ): RequestHandler =>
  (req, res, next) => {
    // `void` is deliberate: the returned promise is fully handled by .catch, and
    // Express ignores return values from handlers anyway.
    void fn(req as Req, res, next).catch(next);
  };
