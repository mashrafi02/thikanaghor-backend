import { hash, verify, type Algorithm } from '@node-rs/argon2';

/**
 * `Algorithm.Argon2id`, inlined.
 *
 * @node-rs/argon2 exports Algorithm as an ambient `const enum`, which cannot be
 * imported as a value under `verbatimModuleSyntax`. The numeric value is fixed by
 * the Argon2 specification, so pinning it here is safe.
 */
const ARGON2ID: Algorithm = 2;

/**
 * Password hashing.
 *
 * Argon2id with OWASP's recommended baseline (19 MiB memory, 2 iterations, 1 lane).
 * These parameters are embedded in the resulting hash string, so raising them later
 * does not invalidate existing hashes — verification reads each hash's own settings.
 */
const ARGON2_OPTIONS = {
  algorithm: ARGON2ID,
  memoryCost: 19_456, // KiB
  timeCost: 2,
  parallelism: 1,
} as const;

/** Rejecting very long inputs bounds the work an unauthenticated caller can trigger. */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export async function hashPassword(plain: string): Promise<string> {
  return hash(plain, ARGON2_OPTIONS);
}

/**
 * Never throws on a malformed or corrupt stored hash — it returns false, so a bad
 * row in the database reads as "wrong password" rather than a 500 that tells an
 * attacker they found something interesting.
 */
export async function verifyPassword(storedHash: string, plain: string): Promise<boolean> {
  try {
    // No options passed on purpose: the cost parameters are encoded in the stored
    // hash, so verification must read them from there rather than from the current
    // ARGON2_OPTIONS. Otherwise raising the cost would invalidate every old hash.
    return await verify(storedHash, plain);
  } catch {
    return false;
  }
}

/**
 * Constant-work decoy for logins against an unknown email.
 *
 * Without this, "no such user" returns in ~1ms while a real user's failed password
 * takes ~50ms, and that gap alone reveals which email addresses have accounts.
 * Hashing a throwaway value makes both paths cost the same.
 */
const DUMMY_HASH_INPUT = 'thikanaghor-timing-equaliser';
let dummyHash: string | undefined;

export async function burnPasswordVerifyTime(): Promise<void> {
  dummyHash ??= await hashPassword(DUMMY_HASH_INPUT);
  await verifyPassword(dummyHash, 'not-the-password');
}
