import type { Request } from 'express';
import { requireUser } from '../middlewares/protect.js';
import * as dashboardService from '../services/dashboard.service.js';
import { serializeProperty } from '../services/property.serializer.js';
import * as settingsService from '../services/settings.service.js';
import type { SessionContextInfo } from '../services/session.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { asyncErrorHandler } from '../utils/asyncErrorHandler.js';
import type {
  AttentionQuery,
  DashboardQuery,
  UpdateSettingsInput,
} from '../validators/settings.validator.js';

function context(req: Request): SessionContextInfo {
  return { userAgent: req.get('user-agent'), ip: req.ip };
}

/** Stat cards: totals, earnings, pipeline and performance. */
export const getStats = asyncErrorHandler(async (_req, res) => {
  const stats = await dashboardService.getStats();
  sendSuccess(res, { data: { stats } });
});

/** Feeds both the earnings area chart and the added-vs-closed line chart. */
export const getTimeseries = asyncErrorHandler(async (req, res) => {
  const { months } = req.query as unknown as DashboardQuery;
  const points = await dashboardService.getTimeseries(months);

  sendSuccess(res, { data: { months, points } });
});

/** Feeds the status/type pie chart. */
export const getDistribution = asyncErrorHandler(async (_req, res) => {
  const distribution = await dashboardService.getDistribution();
  sendSuccess(res, { data: distribution });
});

/** Deals that have gone quiet. */
export const getAttention = asyncErrorHandler(async (req, res) => {
  const { limit } = req.query as unknown as AttentionQuery;
  const entries = await dashboardService.getAttentionList(limit);

  sendSuccess(res, {
    data: {
      items: entries.map((entry) => ({
        ...serializeProperty(entry.property),
        daysSinceLastChange: entry.daysSinceLastChange,
      })),
      total: entries.length,
    },
  });
});

// ── settings ─────────────────────────────────────────────────────────────────

export const getSettings = asyncErrorHandler(async (_req, res) => {
  const settings = await settingsService.getSettings();
  sendSuccess(res, { data: { settings: settingsService.serializeSettings(settings) } });
});

export const updateSettings = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const settings = await settingsService.updateSettings(
    req.body as UpdateSettingsInput,
    user.id,
    context(req),
  );

  sendSuccess(res, {
    message: 'Settings updated',
    data: { settings: settingsService.serializeSettings(settings) },
  });
});
