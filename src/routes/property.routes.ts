import { Router } from 'express';
import * as propertyController from '../controllers/property.controller.js';
import { csrfProtection } from '../middlewares/csrf.js';
import { protect } from '../middlewares/protect.js';
import { validate } from '../middlewares/validate.js';
import { uuidParam } from '../validators/common.validator.js';
import {
  changeStatusSchema,
  closeDealSchema,
  commissionReceivedSchema,
  createPropertySchema,
  listPropertiesSchema,
  updatePropertySchema,
} from '../validators/property.validator.js';

const router: Router = Router();

/**
 * Every route here requires a session, so `protect` is applied once at the router
 * level rather than repeated per route. That ordering matters: a new route added
 * below inherits authentication automatically and cannot accidentally be left public.
 *
 * CSRF is applied per mutating route (it is a no-op on GET anyway).
 */
router.use(protect);

const idParam = uuidParam('id');

router
  .route('/')
  .get(validate({ query: listPropertiesSchema }), propertyController.listProperties)
  .post(
    csrfProtection,
    validate({ body: createPropertySchema }),
    propertyController.createProperty,
  );

/** Must be declared before `/:id`, or Express matches "pipeline" as a property id and
 *  the uuid validator rejects it with a confusing 400. */
router.get('/pipeline', propertyController.getPipeline);

/** Same ordering rule: "videos" must not be swallowed by `/:id`. */
router.get(
  '/videos/:videoId/thumbnail',
  validate({ params: uuidParam('videoId') }),
  propertyController.getVideoThumbnail,
);

router
  .route('/:id')
  .get(validate({ params: idParam }), propertyController.getProperty)
  .patch(
    csrfProtection,
    validate({ params: idParam, body: updatePropertySchema }),
    propertyController.updateProperty,
  )
  .delete(csrfProtection, validate({ params: idParam }), propertyController.deleteProperty);

router.patch(
  '/:id/status',
  csrfProtection,
  validate({ params: idParam, body: changeStatusSchema }),
  propertyController.changeStatus,
);

/** Separate from /status on purpose: closing requires a sale price so the commission
 *  can be computed. See the note in property.validator.ts. */
router.post(
  '/:id/close',
  csrfProtection,
  validate({ params: idParam, body: closeDealSchema }),
  propertyController.closeDeal,
);

router.patch(
  '/:id/commission-received',
  csrfProtection,
  validate({ params: idParam, body: commissionReceivedSchema }),
  propertyController.setCommissionReceived,
);

router.post(
  '/:id/restore',
  csrfProtection,
  validate({ params: idParam }),
  propertyController.restoreProperty,
);

export default router;
