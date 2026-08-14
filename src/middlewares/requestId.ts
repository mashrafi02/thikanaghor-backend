import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Attaches a correlation id to every request and echoes it back as `X-Request-Id`.
 *
 * When something goes wrong the client sees the id in the error body, so a bug report
 * of "it failed, id abc-123" is enough to find the exact request in the logs.
 *
 * An inbound `X-Request-Id` is honoured only if it is a well-formed UUID. Reflecting
 * arbitrary client input into a response header is how header-injection and
 * log-forging bugs start.
 */
export const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.get('x-request-id');
  req.id = incoming && UUID_PATTERN.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
};
