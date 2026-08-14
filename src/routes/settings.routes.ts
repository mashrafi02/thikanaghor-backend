import { Router } from 'express';
import * as dashboardController from '../controllers/dashboard.controller.js';
import { csrfProtection } from '../middlewares/csrf.js';
import { protect } from '../middlewares/protect.js';
import { validate } from '../middlewares/validate.js';
import { updateSettingsSchema } from '../validators/settings.validator.js';

const router: Router = Router();

router.use(protect);

router
  .route('/')
  .get(dashboardController.getSettings)
  .patch(
    csrfProtection,
    validate({ body: updateSettingsSchema }),
    dashboardController.updateSettings,
  );

export default router;
