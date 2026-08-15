import { type Prisma, PropertyStatus } from '@prisma/client';
import { STALE_DEAL_DAYS } from '../config/constants.js';
import { notDeleted, prisma } from '../config/prisma.js';
import { percentChange, serialize, sum, toDecimal } from '../utils/money.js';
import { ACTIVE_STATUSES } from './property.service.js';

/**
 * Dashboard aggregates.
 *
 * Everything here is computed in SQL rather than by loading rows into Node and
 * reducing. Two reasons: the database can sum a NUMERIC column exactly, and pulling
 * every closed deal into memory to add it up would get slower every year the business
 * runs.
 *
 * Where raw SQL is used it is for month bucketing, which Prisma's query API cannot
 * express. Every value interpolated into those queries goes through a tagged template,
 * so it is sent as a bound parameter and never as SQL text.
 */

// ── helpers ──────────────────────────────────────────────────────────────────

/** Postgres COUNT returns bigint, which Prisma surfaces as a JS BigInt. It does not
 *  survive JSON.stringify, so it is converted at the boundary. */
function toCount(value: bigint | number | null): number {
  if (value === null) return 0;
  return typeof value === 'bigint' ? Number(value) : value;
}

function startOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function addMonths(date: Date, months: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
}

// ── headline stats ───────────────────────────────────────────────────────────

export interface DashboardStats {
  properties: { total: number; active: number; closedWon: number; closedLost: number };
  buyers: { total: number; active: number };
  earnings: {
    total: string;
    received: string;
    pending: string;
    thisMonth: string;
    lastMonth: string;
    monthChangePercent: number | null;
  };
  pipeline: { activeDeals: number; projectedCommission: string };
  performance: {
    conversionRate: number | null;
    avgDaysToClose: number | null;
    staleDeals: number;
  };
}

export async function getStats(): Promise<DashboardStats> {
  const now = new Date();
  const thisMonthStart = startOfMonth(now);
  const lastMonthStart = addMonths(thisMonthStart, -1);
  const staleCutoff = new Date(now.getTime() - STALE_DEAL_DAYS * 86_400_000);

  const [
    totalProperties,
    activeProperties,
    closedWon,
    closedLost,
    totalBuyers,
    activeBuyers,
    commissionTotals,
    thisMonthRows,
    lastMonthRows,
    activeForPipeline,
    avgDaysRow,
    staleDeals,
  ] = await Promise.all([
    prisma.property.count({ where: notDeleted }),
    prisma.property.count({ where: { ...notDeleted, status: { in: [...ACTIVE_STATUSES] } } }),
    prisma.property.count({ where: { ...notDeleted, status: PropertyStatus.CLOSED_WON } }),
    prisma.property.count({ where: { ...notDeleted, status: PropertyStatus.CLOSED_LOST } }),
    prisma.buyer.count({ where: notDeleted }),
    prisma.buyer.count({ where: { ...notDeleted, status: { in: ['ACTIVE', 'MATCHED'] } } }),

    // Split received vs pending in one pass rather than two aggregate queries.
    prisma.property.groupBy({
      by: ['commissionReceived'],
      where: { ...notDeleted, status: PropertyStatus.CLOSED_WON },
      _sum: { commissionAmount: true },
    }),

    prisma.property.findMany({
      where: {
        ...notDeleted,
        status: PropertyStatus.CLOSED_WON,
        closedAt: { gte: thisMonthStart },
      },
      select: { commissionAmount: true },
    }),
    prisma.property.findMany({
      where: {
        ...notDeleted,
        status: PropertyStatus.CLOSED_WON,
        closedAt: { gte: lastMonthStart, lt: thisMonthStart },
      },
      select: { commissionAmount: true },
    }),

    // Projected pipeline needs price × rate per row, which no single aggregate can
    // express — the multiplication has to happen before the sum.
    prisma.property.findMany({
      where: { ...notDeleted, status: { in: [...ACTIVE_STATUSES] } },
      select: { askingPrice: true, commissionRate: true },
    }),

    prisma.$queryRaw<{ avg_days: number | null }[]>`
      SELECT AVG(EXTRACT(EPOCH FROM ("closedAt" - "createdAt")) / 86400)::float AS avg_days
      FROM properties
      WHERE status = 'CLOSED_WON' AND "deletedAt" IS NULL AND "closedAt" IS NOT NULL
    `,

    prisma.property.count({
      where: {
        ...notDeleted,
        status: { in: [...ACTIVE_STATUSES] },
        // Every property gets an opening StatusEvent at creation, so `every` here
        // means "nothing has happened recently", not "has no events".
        statusEvents: { every: { createdAt: { lt: staleCutoff } } },
      },
    }),
  ]);

  const received = commissionTotals.find((row) => row.commissionReceived)?._sum
    .commissionAmount;
  const pending = commissionTotals.find((row) => !row.commissionReceived)?._sum
    .commissionAmount;
  const total = sum([received, pending]);

  const thisMonth = sum(thisMonthRows.map((row) => row.commissionAmount));
  const lastMonth = sum(lastMonthRows.map((row) => row.commissionAmount));

  const projectedCommission = activeForPipeline.reduce((accumulator, property) => {
    const price = toDecimal(property.askingPrice);
    if (!price) return accumulator;
    return accumulator.plus(price.times(property.commissionRate.toString()).dividedBy(100));
  }, toDecimal('0')!);

  const closedTotal = closedWon + closedLost;

  return {
    properties: {
      total: totalProperties,
      active: activeProperties,
      closedWon,
      closedLost,
    },
    buyers: { total: totalBuyers, active: activeBuyers },
    earnings: {
      total: serialize(total)!,
      received: serialize(received ?? '0')!,
      pending: serialize(pending ?? '0')!,
      thisMonth: serialize(thisMonth)!,
      lastMonth: serialize(lastMonth)!,
      monthChangePercent: percentChange(thisMonth, lastMonth),
    },
    pipeline: {
      activeDeals: activeProperties,
      projectedCommission: serialize(projectedCommission)!,
    },
    performance: {
      // Only meaningful once something has actually concluded. Reporting 0% when
      // nothing has closed yet would read as failure rather than "no data".
      conversionRate:
        closedTotal === 0 ? null : Math.round((closedWon / closedTotal) * 1000) / 10,
      avgDaysToClose:
        avgDaysRow[0]?.avg_days == null ? null : Math.round(avgDaysRow[0].avg_days * 10) / 10,
      staleDeals,
    },
  };
}

// ── time series (area + line charts) ─────────────────────────────────────────

interface EarningsMonthRow {
  month: Date;
  received: Prisma.Decimal | null;
  pending: Prisma.Decimal | null;
  deals_closed: bigint;
}

interface ActivityMonthRow {
  month: Date;
  properties_added: bigint;
}

export interface TimeseriesPoint {
  month: string;
  received: string;
  pending: string;
  total: string;
  dealsClosed: number;
  propertiesAdded: number;
}

/**
 * Monthly figures for the dashboard's area and line charts.
 *
 * `generate_series` produces a row per month whether or not anything happened in it,
 * so a quiet month renders as a zero rather than vanishing and making the chart lie
 * about the shape of the year.
 *
 * Run as two queries rather than one: joining both property relationships in a single
 * statement would multiply rows and silently inflate the sums.
 */
export async function getTimeseries(months: number): Promise<TimeseriesPoint[]> {
  const offset = months - 1;

  const earningsRows = await prisma.$queryRaw<EarningsMonthRow[]>`
    WITH month_series AS (
      SELECT generate_series(
        date_trunc('month', CURRENT_DATE) - make_interval(months => ${offset}::int),
        date_trunc('month', CURRENT_DATE),
        interval '1 month'
      ) AS month
    )
    SELECT
      m.month,
      COALESCE(SUM(p."commissionAmount") FILTER (WHERE p."commissionReceived"), 0) AS received,
      COALESCE(SUM(p."commissionAmount") FILTER (WHERE NOT p."commissionReceived"), 0) AS pending,
      COUNT(p.id) AS deals_closed
    FROM month_series m
    LEFT JOIN properties p
      ON date_trunc('month', p."closedAt") = m.month
      AND p.status = 'CLOSED_WON'
      AND p."deletedAt" IS NULL
    GROUP BY m.month
    ORDER BY m.month
  `;

  const activityRows = await prisma.$queryRaw<ActivityMonthRow[]>`
    WITH month_series AS (
      SELECT generate_series(
        date_trunc('month', CURRENT_DATE) - make_interval(months => ${offset}::int),
        date_trunc('month', CURRENT_DATE),
        interval '1 month'
      ) AS month
    )
    SELECT
      m.month,
      COUNT(p.id) AS properties_added
    FROM month_series m
    LEFT JOIN properties p
      ON date_trunc('month', p."createdAt") = m.month
      AND p."deletedAt" IS NULL
    GROUP BY m.month
    ORDER BY m.month
  `;

  const addedByMonth = new Map(
    activityRows.map((row) => [row.month.toISOString(), toCount(row.properties_added)]),
  );

  return earningsRows.map((row) => {
    const received = toDecimal(row.received) ?? toDecimal('0')!;
    const pending = toDecimal(row.pending) ?? toDecimal('0')!;

    return {
      // YYYY-MM — the frontend formats this for display in the user's language.
      month: row.month.toISOString().slice(0, 7),
      received: serialize(received)!,
      pending: serialize(pending)!,
      total: serialize(received.plus(pending))!,
      dealsClosed: toCount(row.deals_closed),
      propertiesAdded: addedByMonth.get(row.month.toISOString()) ?? 0,
    };
  });
}

// ── distribution (pie chart) ─────────────────────────────────────────────────

export interface DistributionSlice {
  key: string;
  count: number;
}

export async function getDistribution(): Promise<{
  byStatus: DistributionSlice[];
  byType: DistributionSlice[];
}> {
  const [byStatus, byType] = await Promise.all([
    prisma.property.groupBy({
      by: ['status'],
      where: notDeleted,
      _count: { _all: true },
    }),
    prisma.property.groupBy({
      by: ['type'],
      where: notDeleted,
      _count: { _all: true },
    }),
  ]);

  return {
    byStatus: byStatus
      .map((row) => ({ key: row.status, count: row._count._all }))
      .sort((a, b) => b.count - a.count),
    byType: byType
      .map((row) => ({ key: row.type, count: row._count._all }))
      .sort((a, b) => b.count - a.count),
  };
}

// ── attention list ───────────────────────────────────────────────────────────

/**
 * Active deals with no status change in STALE_DEAL_DAYS.
 *
 * The single most useful thing on the dashboard: a referral business loses money to
 * deals quietly going cold, not to deals going wrong.
 */
export async function getAttentionList(limit = 20) {
  const cutoff = new Date(Date.now() - STALE_DEAL_DAYS * 86_400_000);

  const properties = await prisma.property.findMany({
    where: {
      ...notDeleted,
      status: { in: [...ACTIVE_STATUSES] },
      statusEvents: { every: { createdAt: { lt: cutoff } } },
    },
    include: {
      phones: { orderBy: { sortOrder: 'asc' } },
      videos: true,
      statusEvents: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
    orderBy: { updatedAt: 'asc' },
    take: limit,
  });

  return properties.map((property) => {
    const lastEvent = property.statusEvents[0];
    const daysSinceLastChange = lastEvent
      ? Math.floor((Date.now() - lastEvent.createdAt.getTime()) / 86_400_000)
      : null;

    return { property, daysSinceLastChange };
  });
}
