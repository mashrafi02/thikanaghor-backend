import type { Server } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { checkDatabaseConnection, disconnectPrisma } from './config/prisma.js';
import { logger } from './utils/logger.js';

/**
 * Process bootstrap and lifecycle.
 *
 * Three concerns beyond "listen on a port":
 *
 *  1. Fail fast. If the database is unreachable at boot, exit rather than start and
 *     serve 500s — a platform restart loop is a louder, more useful signal than a
 *     service that is up but broken.
 *  2. Shut down gracefully. On SIGTERM (which Render sends on every deploy) stop
 *     accepting connections, let in-flight requests finish, then close the DB pool.
 *  3. Never limp on after an unhandled rejection or uncaught exception. Process state
 *     is unknown at that point; log it and let the platform restart us clean.
 */

const SHUTDOWN_TIMEOUT_MS = 10_000;

let server: Server | undefined;
let shuttingDown = false;

async function start(): Promise<void> {
  const databaseUp = await checkDatabaseConnection();
  if (!databaseUp) {
    logger.fatal(
      'Cannot reach the database. Check DATABASE_URL and that Postgres is running.',
    );
    process.exit(1);
  }

  const app = createApp();

  server = app.listen(env.PORT, () => {
    logger.info(
      { port: env.PORT, env: env.NODE_ENV, corsOrigins: env.CORS_ORIGIN },
      `ThikanaGhor API listening on http://localhost:${String(env.PORT)}`,
    );
  });

  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      logger.fatal(`Port ${String(env.PORT)} is already in use.`);
    } else {
      logger.fatal({ err: error }, 'Server failed to start');
    }
    process.exit(1);
  });
}

async function shutdown(signal: string): Promise<void> {
  // A second Ctrl-C should not restart the sequence mid-flight.
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info({ signal }, 'Shutting down');

  // Hard deadline: if a request hangs, exiting late is better than never. Unref so
  // this timer alone does not keep the process alive.
  const forceExit = setTimeout(() => {
    logger.error('Graceful shutdown timed out — forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  try {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server?.close((error) => (error ? reject(error) : resolve()));
      });
      logger.info('HTTP server closed');
    }

    await disconnectPrisma();
    logger.info('Database pool closed');

    clearTimeout(forceExit);
    process.exit(0);
  } catch (error) {
    logger.error({ err: error }, 'Error during shutdown');
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection — shutting down');
  void shutdown('unhandledRejection');
});

process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'Uncaught exception — shutting down');
  void shutdown('uncaughtException');
});

start().catch((error: unknown) => {
  logger.fatal({ err: error }, 'Startup failed');
  process.exit(1);
});
