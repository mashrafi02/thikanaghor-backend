import { Router } from 'express';
import { checkDatabaseConnection } from '../config/prisma.js';
import { asyncErrorHandler } from '../utils/asyncErrorHandler.js';

const router: Router = Router();

/**
 * Liveness + readiness in one endpoint.
 *
 * Returns 503 when the database is unreachable, so a platform health check treats
 * "process is up but cannot serve requests" as unhealthy. Reporting 200 with a
 * `database: "down"` field would look fine to every automated checker.
 *
 * Public by design — it must answer before authentication is possible. It reports
 * nothing an unauthenticated caller could exploit: no version, no connection string,
 * no dependency detail.
 */
router.get(
  '/',
  asyncErrorHandler(async (_req, res) => {
    const databaseUp = await checkDatabaseConnection();

    res.status(databaseUp ? 200 : 503).json({
      status: databaseUp ? 'success' : 'error',
      data: {
        api: 'up',
        database: databaseUp ? 'up' : 'down',
        uptime: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      },
    });
  }),
);

export default router;
