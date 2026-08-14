import { pino } from 'pino';
import { env } from '../config/env.js';

/**
 * Structured logging.
 *
 * The redaction list is the important part: pino writes whole objects, so without it
 * a single `logger.info({ req })` would put the session cookie and the password from
 * a login body straight into the log file. Paths are matched exactly, so each place
 * a secret can appear needs its own entry.
 */
const REDACTED_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  'password',
  'confirmPassword',
  'currentPassword',
  'newPassword',
  'passwordHash',
  'token',
  'tokenHash',
  '*.password',
  '*.passwordHash',
  '*.token',
];

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
  base: undefined, // drop pid/hostname — noise for a single-instance service
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level: (label) => ({ level: label }),
  },
  // Pretty output in development only. In production the raw JSON goes to Render's
  // log drain, which parses it.
  ...(env.isDev && {
    transport: {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'HH:MM:ss',
        ignore: 'pid,hostname',
        singleLine: false,
      },
    },
  }),
});

export type Logger = typeof logger;
