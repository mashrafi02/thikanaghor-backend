// Prisma CLI configuration.
//
// Replaces the deprecated `prisma` key in package.json (removed in Prisma 7).
// Note: once this file exists, the Prisma CLI no longer auto-loads .env, so the
// dotenv import below is load-bearing — without it `DATABASE_URL` is undefined
// and every CLI command fails.
import 'dotenv/config';
import path from 'node:path';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: path.join('prisma', 'schema.prisma'),
  migrations: {
    seed: 'tsx prisma/seed.ts',
  },
});
