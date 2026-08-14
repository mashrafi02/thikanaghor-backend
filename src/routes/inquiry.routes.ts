import { Router } from 'express';
import * as buyerController from '../controllers/buyer.controller.js';
import { csrfProtection } from '../middlewares/csrf.js';
import { protect } from '../middlewares/protect.js';
import { validate } from '../middlewares/validate.js';
import { uuidParam } from '../validators/common.validator.js';
import { createInquirySchema, updateInquirySchema } from '../validators/buyer.validator.js';

const router: Router = Router();

router.use(protect);

const idParam = uuidParam('id');

router.post(
  '/',
  csrfProtection,
  validate({ body: createInquirySchema }),
  buyerController.createInquiry,
);

router
  .route('/:id')
  .patch(
    csrfProtection,
    validate({ params: idParam, body: updateInquirySchema }),
    buyerController.updateInquiry,
  )
  .delete(csrfProtection, validate({ params: idParam }), buyerController.deleteInquiry);

export default router;
