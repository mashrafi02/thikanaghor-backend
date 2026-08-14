import { PrismaClient } from '@prisma/client';
import { env } from './env.js';

/**
 * Prisma client singleton.
 *
 * A note on soft deletes: `Property` and `Buyer` carry `deletedAt`, and it would be
 * tempting to hide those rows with a global `$extends` query filter. This code does
 * not, deliberately — a global filter also hides rows from the restore path and from
 * admin/aggregate queries, and the resulting bugs are invisible at the call site.
 * Instead every read passes the `notDeleted` filter below explicitly. It is three
 * more characters and it is always obvious which rows a query can see.
 */

const prismaClientSingleton = () =>
  new PrismaClient({
    log: env.isDev
      ? [
          { emit: 'event', level: 'query' },
          { emit: 'stdout', level: 'warn' },
          { emit: 'stdout', level: 'error' },
        ]
      : [{ emit: 'stdout', level: 'error' }],
    errorFormat: env.isDev ? 'pretty' : 'minimal',
  });

// tsx watch restarts the process on change rather than hot-reloading the module,
// but this guard costs nothing and prevents connection-pool exhaustion if the
// module is ever imported twice (as happens under Vitest).
const globalForPrisma = globalThis as unknown as {
  prisma: ReturnType<typeof prismaClientSingleton> | undefined;
};

export const prisma = globalForPrisma.prisma ?? prismaClientSingleton();

if (!env.isProd) {
  globalForPrisma.prisma = prisma;
}

/** Standard filter for soft-deleted rows. Spread into every read `where` clause. */
export const notDeleted = { deletedAt: null } as const;

/** Used by the health route: a real round-trip, not just "is the client object here". */
export async function checkDatabaseConnection(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
}
