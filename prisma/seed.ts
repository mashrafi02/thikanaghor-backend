import { prisma } from '../src/config/prisma.js';

/**
 * Idempotent seed. Creates only the singleton Settings row.
 *
 * Deliberately does NOT create an admin user: a seed that writes a default password
 * is a seed that eventually runs against production. Account creation is interactive
 * and lives in `scripts/create-admin.ts`.
 */
async function main(): Promise<void> {
  const settings = await prisma.settings.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      defaultCommissionRate: '2.00',
      currency: 'BDT',
      locale: 'bn',
    },
  });

  console.log('Settings ready:', {
    defaultCommissionRate: settings.defaultCommissionRate.toString(),
    currency: settings.currency,
    locale: settings.locale,
  });

  const userCount = await prisma.user.count();
  if (userCount === 0) {
    console.log('\nNo user account exists yet. Create one with:\n  npm run create:admin\n');
  }
}

// The disconnect must be awaited. An open Prisma connection keeps the Node event
// loop alive, so a fire-and-forget `void prisma.$disconnect()` leaves the process
// hanging — which in turn hangs `prisma migrate dev`, since it waits for the seed.
try {
  await main();
} catch (error) {
  console.error('Seed failed:', error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
