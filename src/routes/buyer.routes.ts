import { Router } from 'express';
import * as buyerController from '../controllers/buyer.controller.js';
import { csrfProtection } from '../middlewares/csrf.js';
import { protect } from '../middlewares/protect.js';
import { validate } from '../middlewares/validate.js';
import { uuidParam } from '../validators/common.validator.js';
import {
  createBuyerSchema,
  listBuyersSchema,
  updateBuyerSchema,
} from '../validators/buyer.validator.js';

const router: Router = Router();

// `protect` before CSRF, so a logged-out client is told to log in rather than to
// refresh for a token. See the note in auth.routes.ts.
router.use(protect);

const idParam = uuidParam('id');

router
  .route('/')
  .get(validate({ query: listBuyersSchema }), buyerController.listBuyers)
  .post(csrfProtection, validate({ body: createBuyerSchema }), buyerController.createBuyer);

router
  .route('/:id')
  .get(validate({ params: idParam }), buyerController.getBuyer)
  .patch(
    csrfProtection,
    validate({ params: idParam, body: updateBuyerSchema }),
    buyerController.updateBuyer,
  )
  .delete(csrfProtection, validate({ params: idParam }), buyerController.deleteBuyer);

router.post(
  '/:id/restore',
  csrfProtection,
  validate({ params: idParam }),
  buyerController.restoreBuyer,
);

/** Properties worth showing this buyer, scored and explained. */
router.get('/:id/matches', validate({ params: idParam }), buyerController.getMatches);

export default router;
