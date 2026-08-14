import type { RequestHandler } from 'express';
import { z } from 'zod';

/**
 * Request validation.
 *
 * Parses body, query and params against Zod schemas and replaces each with the
 * *parsed* result. That replacement is the point: downstream code then receives
 * coerced values (numbers as numbers, dates as Dates) with unknown keys stripped,
 * so nothing unvalidated can reach Prisma.
 *
 * All three sections are parsed in a single schema so one bad request reports every
 * problem at once, rather than making the user fix fields one round-trip at a time.
 * The `body`/`query`/`params` prefix this produces on issue paths is stripped by
 * error.controller.ts before the response goes out.
 */

export interface ValidationSchemas {
  body?: z.ZodTypeAny;
  query?: z.ZodTypeAny;
  params?: z.ZodTypeAny;
}

export const validate = (schemas: ValidationSchemas): RequestHandler => {
  const combined = z.object({
    body: schemas.body ?? z.unknown(),
    query: schemas.query ?? z.unknown(),
    params: schemas.params ?? z.unknown(),
  });

  return (req, _res, next) => {
    const result = combined.safeParse({
      // @types/express types req.body as `any`. Narrowing to unknown at this
      // boundary is the whole point of the middleware: nothing downstream should
      // see an unvalidated value with a permissive type.
      body: req.body as unknown,
      query: req.query,
      params: req.params,
    });

    if (!result.success) {
      next(result.error);
      return;
    }

    // Zod infers `any` for a ZodTypeAny field; narrowing to unknown here keeps the
    // rest of this function honest about what it actually knows.
    const parsed = result.data as { body: unknown; query: unknown; params: unknown };

    if (schemas.body) {
      req.body = parsed.body;
    }

    // req.query and req.params are getter-backed: their contents can be rewritten,
    // but the properties themselves cannot be reassigned. Clear and refill instead.
    if (schemas.query) {
      replaceContents(req.query, parsed.query);
    }

    if (schemas.params) {
      replaceContents(req.params, parsed.params);
    }

    next();
  };
};

function replaceContents(target: object, parsed: unknown): void {
  const mutable = target as Record<string, unknown>;
  for (const key of Object.keys(mutable)) {
    delete mutable[key];
  }
  if (parsed && typeof parsed === 'object') {
    Object.assign(mutable, parsed);
  }
}
