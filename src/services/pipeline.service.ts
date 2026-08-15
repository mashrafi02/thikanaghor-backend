import { type PropertyStatus } from '@prisma/client';
import { STALE_DEAL_DAYS } from '../config/constants.js';
import { notDeleted, prisma } from '../config/prisma.js';
import { serialize, sum, toDecimal } from '../utils/money.js';
import { ACTIVE_STATUSES, allowedNextStatuses } from './property.service.js';

/**
 * The Kanban board's data.
 *
 * Its own endpoint rather than a filtered call to `/properties`, for two reasons that
 * both come down to correctness rather than convenience:
 *
 *  • **The column headers carry a summed value.** Money is `NUMERIC(14,2)` serialised as
 *    strings precisely so it never round-trips through a float. A client summing those
 *    strings would have to `Number()` them, reintroducing exactly the error the rest of
 *    the stack avoids. The sums are computed here with Decimal and sent as strings.
 *  • **The board needs the transition map.** The list serializer omits
 *    `allowedNextStatuses` (only the detail shape carries it), and it is a pure function
 *    of status — so it is sent **once per column**, not once per card.
 *
 * The board is deliberately uncapped per column: a referral business running five active
 * stages does not have a thousand live deals, and a paginated Kanban column is a worse
 * lie than a long one. `MAX_CARDS_PER_COLUMN` is a safety valve, and the response says
 * when it clipped so the UI can link to the filtered list instead of silently hiding
 * rows.
 */

const MAX_CARDS_PER_COLUMN = 100;

export interface PipelineColumn {
  status: PropertyStatus;
  count: number;
  /** Summed asking price of the cards in this column. */
  totalValue: string;
  /** Summed projected commission — what this column is worth if it all closes. */
  projectedCommission: string;
  /** Statuses a card in this column may legally move to. */
  allowedNextStatuses: readonly PropertyStatus[];
  /** True when `count` exceeds what was returned, so the UI can say so. */
  truncated: boolean;
}

export async function getPipeline() {
  const staleCutoff = new Date(Date.now() - STALE_DEAL_DAYS * 86_400_000);

  const properties = await prisma.property.findMany({
    where: { ...notDeleted, status: { in: [...ACTIVE_STATUSES] } },
    include: {
      phones: { orderBy: { sortOrder: 'asc' } },
      videos: true,
      statusEvents: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
    // Oldest-touched first: the card most in need of attention sits at the top of its
    // column, which is the only ordering a pipeline board can justify by default.
    orderBy: { updatedAt: 'asc' },
  });

  const byStatus = new Map<PropertyStatus, typeof properties>();
  for (const status of ACTIVE_STATUSES) byStatus.set(status, []);
  for (const property of properties) byStatus.get(property.status)?.push(property);

  const columns: PipelineColumn[] = [];
  const items: { status: PropertyStatus; rows: typeof properties }[] = [];

  for (const status of ACTIVE_STATUSES) {
    const rows = byStatus.get(status) ?? [];

    // Kept at full precision and rounded once at the end, rather than rounding each row
    // and summing the rounded values. That matches how the dashboard computes its
    // projected-commission tile, and the two are visible to the same user minutes apart
    // — a header that disagreed with the dashboard by a paisa would read as a bug.
    const projected = rows.map((property) => {
      const price = toDecimal(property.askingPrice);
      if (!price) return '0';
      return price.times(property.commissionRate.toString()).dividedBy(100).toString();
    });

    columns.push({
      status,
      count: rows.length,
      totalValue: serialize(sum(rows.map((property) => property.askingPrice)))!,
      projectedCommission: serialize(sum(projected))!,
      allowedNextStatuses: allowedNextStatuses(status),
      truncated: rows.length > MAX_CARDS_PER_COLUMN,
    });

    items.push({ status, rows: rows.slice(0, MAX_CARDS_PER_COLUMN) });
  }

  return { columns, items, staleCutoff };
}
