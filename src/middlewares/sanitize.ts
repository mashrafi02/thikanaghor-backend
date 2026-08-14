import type { RequestHandler } from 'express';
import { appError } from '../utils/globalError.js';

/**
 * Light structural cleanup of incoming data, before validation runs.
 *
 * Scope is intentionally narrow — trim whitespace and strip control characters,
 * nothing more. In particular this does NOT convert Bengali digits to ASCII: doing
 * that globally would rewrite Bangla prose the user typed on purpose (see
 * utils/bengali.ts). Numeric coercion is a per-field concern, handled by Zod.
 *
 * It also caps object depth and key count. Zod would reject an absurd payload
 * eventually, but only after walking it; refusing early keeps a hostile request from
 * spending our CPU.
 */

const MAX_DEPTH = 10;
const MAX_KEYS = 200;

/**
 * C0 and C1 control characters, except tab (09), newline (0A) and carriage
 * return (0D). Written as escape sequences rather than literal control bytes so
 * the source stays greppable and survives copy-paste.
 */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g;

function cleanString(value: string): string {
  return value.replace(CONTROL_CHARS, '').trim();
}

function walk(value: unknown, depth: number, budget: { keys: number }): unknown {
  if (depth > MAX_DEPTH) {
    throw appError('BODY_TOO_DEEP');
  }

  if (typeof value === 'string') return cleanString(value);
  if (value === null || typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    budget.keys += value.length;
    if (budget.keys > MAX_KEYS) throw appError('BODY_TOO_MANY_FIELDS');
    return value.map((item) => walk(item, depth + 1, budget));
  }

  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};

  for (const key of Object.keys(source)) {
    budget.keys += 1;
    if (budget.keys > MAX_KEYS) throw appError('BODY_TOO_MANY_FIELDS');

    // Prototype-pollution guard. These keys have no legitimate use in a JSON body,
    // and a permissive downstream merge could turn them into a real problem.
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;

    result[key] = walk(source[key], depth + 1, budget);
  }

  return result;
}

export const sanitize: RequestHandler = (req, _res, next) => {
  try {
    const budget = { keys: 0 };

    if (req.body !== undefined && req.body !== null) {
      req.body = walk(req.body, 0, budget);
    }

    // req.query and req.params are getter-backed on the Express request. Mutating
    // their contents in place is safe; reassigning the property is not.
    for (const target of [req.query, req.params] as Record<string, unknown>[]) {
      if (!target) continue;
      for (const key of Object.keys(target)) {
        target[key] = walk(target[key], 0, budget);
      }
    }

    next();
  } catch (error) {
    next(error);
  }
};
