import type { Request } from 'express';
import { requireUser } from '../middlewares/protect.js';
import {
  serializeBuyer,
  serializeBuyerList,
  serializeMatches,
} from '../services/buyer.serializer.js';
import * as buyerService from '../services/buyer.service.js';
import * as inquiryService from '../services/inquiry.service.js';
import type { SessionContextInfo } from '../services/session.service.js';
import { buildPaginationMeta, sendSuccess } from '../utils/apiResponse.js';
import { asyncErrorHandler } from '../utils/asyncErrorHandler.js';
import { appError } from '../utils/globalError.js';
import { formatPhoneForDisplay } from '../utils/phone.js';
import { serialize } from '../utils/money.js';
import type {
  CreateBuyerInput,
  CreateInquiryInput,
  ListBuyersQuery,
  UpdateBuyerInput,
  UpdateInquiryInput,
} from '../validators/buyer.validator.js';

function context(req: Request): SessionContextInfo {
  return { userAgent: req.get('user-agent'), ip: req.ip };
}

function requireId(req: Request): string {
  const id = req.params['id'];
  if (id === undefined) throw appError('RECORD_NOT_FOUND');
  return id;
}

// ── buyers ───────────────────────────────────────────────────────────────────

export const listBuyers = asyncErrorHandler(async (req, res) => {
  const query = req.query as unknown as ListBuyersQuery;
  const { items, total } = await buyerService.listBuyers(query);

  sendSuccess(res, {
    data: {
      items: serializeBuyerList(items),
      meta: buildPaginationMeta(query.page, query.limit, total),
    },
  });
});

export const getBuyer = asyncErrorHandler(async (req, res) => {
  const buyer = await buyerService.getBuyer(requireId(req));
  sendSuccess(res, { data: { buyer: serializeBuyer(buyer) } });
});

export const createBuyer = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const buyer = await buyerService.createBuyer(
    req.body as CreateBuyerInput,
    user.id,
    context(req),
  );

  sendSuccess(res, {
    statusCode: 201,
    message: 'Buyer added successfully',
    data: { buyer: serializeBuyer(buyer) },
  });
});

export const updateBuyer = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const buyer = await buyerService.updateBuyer(
    requireId(req),
    req.body as UpdateBuyerInput,
    user.id,
    context(req),
  );

  sendSuccess(res, {
    message: 'Buyer updated successfully',
    data: { buyer: serializeBuyer(buyer) },
  });
});

export const deleteBuyer = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  await buyerService.deleteBuyer(requireId(req), user.id, context(req));

  sendSuccess(res, { message: 'Buyer deleted. It can be restored if this was a mistake.' });
});

export const restoreBuyer = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const buyer = await buyerService.restoreBuyer(requireId(req), user.id, context(req));

  sendSuccess(res, { message: 'Buyer restored', data: { buyer: serializeBuyer(buyer) } });
});

export const getMatches = asyncErrorHandler(async (req, res) => {
  const matches = await buyerService.findMatches(requireId(req));

  sendSuccess(res, {
    data: { matches: serializeMatches(matches), total: matches.length },
  });
});

// ── inquiries ────────────────────────────────────────────────────────────────

/** Inquiry responses are small enough not to warrant their own serializer module. */
function serializeInquiry(inquiry: Awaited<ReturnType<typeof inquiryService.createInquiry>>) {
  return {
    id: inquiry.id,
    status: inquiry.status,
    offeredPrice: serialize(inquiry.offeredPrice),
    visitedAt: inquiry.visitedAt,
    notes: inquiry.notes,
    createdAt: inquiry.createdAt,
    updatedAt: inquiry.updatedAt,
    property: {
      id: inquiry.property.id,
      title: inquiry.property.title,
      type: inquiry.property.type,
      status: inquiry.property.status,
      askingPrice: serialize(inquiry.property.askingPrice),
    },
    buyer: {
      id: inquiry.buyer.id,
      name: inquiry.buyer.name,
      // Primary number only, matching what the include selects.
      phone: inquiry.buyer.phones[0]?.number ?? null,
      phoneDisplay: inquiry.buyer.phones[0]
        ? formatPhoneForDisplay(inquiry.buyer.phones[0].number)
        : null,
      status: inquiry.buyer.status,
    },
  };
}

export const createInquiry = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const inquiry = await inquiryService.createInquiry(
    req.body as CreateInquiryInput,
    user.id,
    context(req),
  );

  sendSuccess(res, {
    statusCode: 201,
    message: 'Buyer linked to property',
    data: { inquiry: serializeInquiry(inquiry) },
  });
});

export const updateInquiry = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const inquiry = await inquiryService.updateInquiry(
    requireId(req),
    req.body as UpdateInquiryInput,
    user.id,
    context(req),
  );

  sendSuccess(res, {
    message: 'Inquiry updated',
    data: { inquiry: serializeInquiry(inquiry) },
  });
});

export const deleteInquiry = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  await inquiryService.deleteInquiry(requireId(req), user.id, context(req));

  sendSuccess(res, { message: 'Link removed' });
});
