import compression from 'compression';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import { pinoHttp } from 'pino-http';
import { JSON_BODY_LIMIT } from './config/constants.js';
import { env } from './config/env.js';
import { globalErrorHandler } from './controllers/error.controller.js';
import { notFoundHandler } from './middlewares/notFound.js';
import { generalRateLimit } from './middlewares/rateLimit.js';
import { requestId } from './middlewares/requestId.js';
import { sanitize } from './middlewares/sanitize.js';
import { corsMiddleware, securityHeaders } from './middlewares/security.js';
import routes from './routes/index.js';
import { logger } from './utils/logger.js';

/**
 * Express application.
 *
 * Exported separately from server.ts so integration tests can drive it with Supertest
 * without binding a port.
 *
 * Middleware order is load-bearing and roughly: identify → protect → parse → clean →
 * route → handle errors. Notably, requestId comes first so every later log line can
 * be correlated, and the error handler comes last so it can catch everything above it.
 */
export function createApp(): Express {
  const app = express();

  // Behind Render/Vercel, X-Forwarded-For carries the real client IP. Without this
  // Express reports the proxy's address and rate limiting becomes meaningless.
  // Set to an exact hop count rather than `true`, which would trust a spoofed header.
  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');
  // Bangla content is UTF-8; strict routing off so /api/properties and
  // /api/properties/ behave identically.
  app.set('strict routing', false);

  app.use(requestId);
  app.use(securityHeaders);
  app.use(corsMiddleware);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as { id?: string }).id ?? 'unknown',
      // 4xx is the client's problem, not an application warning.
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'debug';
        return 'info';
      },
      // The default serialisers log full header sets; these keep the noise down and
      // reduce the chance of a secret slipping past the redaction list.
      serializers: {
        req: (req: { method: string; url: string }) => ({
          method: req.method,
          url: req.url,
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      autoLogging: {
        ignore: (req) => req.url === '/api/health',
      },
    }),
  );

  app.use(express.json({ limit: JSON_BODY_LIMIT }));
  app.use(express.urlencoded({ extended: false, limit: JSON_BODY_LIMIT }));
  app.use(cookieParser());
  app.use(compression());

  app.use(generalRateLimit);
  app.use(sanitize);

  app.use('/api', routes);

  // Order matters: unmatched routes become a 404 error, which the global handler
  // then renders in the standard envelope.
  app.use(notFoundHandler);
  app.use(globalErrorHandler);

  return app;
}
