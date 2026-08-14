import { Router } from 'express';
import * as dashboardController from '../controllers/dashboard.controller.js';
import { protect } from '../middlewares/protect.js';
import { validate } from '../middlewares/validate.js';
import {
  attentionQuerySchema,
  dashboardQuerySchema,
} from '../validators/settings.validator.js';

const router: Router = Router();

// All read-only, so no CSRF is required — but every route still needs a session.
router.use(protect);

router.get('/stats', dashboardController.getStats);
router.get(
  '/timeseries',
  validate({ query: dashboardQuerySchema }),
  dashboardController.getTimeseries,
);
router.get('/distribution', dashboardController.getDistribution);
router.get(
  '/attention',
  validate({ query: attentionQuerySchema }),
  dashboardController.getAttention,
);

export default router;
