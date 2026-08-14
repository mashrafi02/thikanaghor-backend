/**
 * Express Request augmentation.
 *
 * `.d.ts` with a `declare global` block, so these properties are visible everywhere
 * without an import. Both are optional-by-nature but declared required where the
 * middleware that sets them always runs first (`id`), and optional where it may not
 * (`user`, set only by `protect`).
 */
import type { Request } from 'express';

/** The authenticated principal. Deliberately a narrow subset of the User row —
 *  passwordHash must never be reachable from a request object. */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  locale: string;
}

export interface SessionContext {
  id: string;
  expiresAt: Date;
}

declare global {
  namespace Express {
    interface Request {
      /** Correlation id, set by the requestId middleware before anything else runs. */
      id: string;
      /** Set by `protect`. Absent on public routes. */
      user?: AuthUser;
      /** Set by `protect`, so handlers can reference the current session. */
      session?: SessionContext;
    }
  }
}

/**
 * Request with a typed, already-validated body. The `validate` middleware replaces
 * `req.body` with Zod's parsed output, so controllers can trust this type.
 */
export type TypedRequest<
  TBody = unknown,
  TQuery = unknown,
  TParams extends Record<string, string> = Record<string, string>,
> = Omit<Request, 'body' | 'query' | 'params'> & {
  body: TBody;
  query: TQuery;
  params: TParams;
};
