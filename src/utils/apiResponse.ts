import type { Response } from 'express';

/**
 * Success response envelope.
 *
 * Every successful response has the same shape, so the frontend has exactly one
 * thing to unwrap and RTK Query's `transformResponse` stays trivial:
 *
 *   { "status": "success", "message"?: string, "data"?: { ... } }
 *
 * Errors are shaped by error.controller.ts and always carry `status: "fail" | "error"`,
 * so a client can branch on `status` alone without inspecting HTTP codes.
 */

export interface SuccessBody<T> {
  status: 'success';
  message?: string;
  data?: T;
}

export function sendSuccess<T>(
  res: Response,
  options: { statusCode?: number; message?: string; data?: T } = {},
): void {
  const { statusCode = 200, message, data } = options;

  const body: SuccessBody<T> = { status: 'success' };
  if (message !== undefined) body.message = message;
  if (data !== undefined) body.data = data;

  res.status(statusCode).json(body);
}

/** 204 has no body by definition — sending one is a protocol violation some proxies act on. */
export function sendNoContent(res: Response): void {
  res.status(204).end();
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export function buildPaginationMeta(
  page: number,
  limit: number,
  total: number,
): PaginationMeta {
  const totalPages = limit > 0 ? Math.ceil(total / limit) : 0;
  return {
    page,
    limit,
    total,
    totalPages,
    hasNext: page < totalPages,
    hasPrev: page > 1,
  };
}
