/**
 * Shared list-query helpers.
 *
 * Deliberately narrow. Pagination and sorting genuinely are the same for every
 * entity, so they live here. Filtering is not — a `where` clause for properties has
 * nothing in common with one for buyers, and a generic filter builder that tried to
 * cover both would be harder to read than the two explicit versions it replaced.
 * Each service builds its own `where`.
 */

export interface PaginationInput {
  page: number;
  limit: number;
}

export interface PaginationArgs {
  skip: number;
  take: number;
}

export function toPaginationArgs({ page, limit }: PaginationInput): PaginationArgs {
  return { skip: (page - 1) * limit, take: limit };
}

export type SortDirection = 'asc' | 'desc';

export interface SortInput {
  sortBy?: string | undefined;
  sortOrder?: SortDirection | undefined;
}

/**
 * Builds a Prisma `orderBy` from user input, against an explicit allow-list.
 *
 * The allow-list is a security control, not a convenience: `sortBy` comes from a
 * query string and is interpolated into a database query. Without it, a crafted
 * value could sort by — and thereby probe — a column the API never meant to expose.
 * Anything unrecognised falls back to the default rather than erroring, so a stale
 * bookmark still returns results.
 */
export function buildOrderBy<TField extends string>(
  input: SortInput,
  allowedFields: readonly TField[],
  fallback: { field: TField; direction: SortDirection },
): Record<string, SortDirection> {
  const direction: SortDirection = input.sortOrder === 'asc' ? 'asc' : 'desc';

  const field =
    input.sortBy && (allowedFields as readonly string[]).includes(input.sortBy)
      ? input.sortBy
      : fallback.field;

  const resolvedDirection = input.sortBy ? direction : fallback.direction;

  return { [field]: resolvedDirection };
}

/**
 * A Prisma range filter, omitted entirely when both bounds are absent.
 *
 * Returning `undefined` rather than `{}` matters: an empty object in a `where` clause
 * is a valid filter that matches nothing useful, whereas `undefined` is dropped.
 */
export function rangeFilter<T>(
  min: T | undefined,
  max: T | undefined,
): { gte?: T; lte?: T } | undefined {
  if (min === undefined && max === undefined) return undefined;
  return {
    ...(min !== undefined && { gte: min }),
    ...(max !== undefined && { lte: max }),
  };
}

/** An `in` filter, omitted when the list is absent or empty. */
export function inFilter<T>(values: readonly T[] | undefined): { in: T[] } | undefined {
  return values && values.length > 0 ? { in: [...values] } : undefined;
}

/** Case-insensitive substring match, served by the GIN trigram indexes. */
export function containsFilter(
  value: string | undefined,
): { contains: string; mode: 'insensitive' } | undefined {
  return value ? { contains: value, mode: 'insensitive' } : undefined;
}
