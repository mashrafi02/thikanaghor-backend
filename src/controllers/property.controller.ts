import type { Request } from 'express';
import { requireUser } from '../middlewares/protect.js';
import {
  serializeProperty,
  serializePropertyDetail,
  serializePropertyList,
} from '../services/property.serializer.js';
import * as pipelineService from '../services/pipeline.service.js';
import * as propertyService from '../services/property.service.js';
import * as thumbnailService from '../services/videoThumbnail.service.js';
import type { SessionContextInfo } from '../services/session.service.js';
import { buildPaginationMeta, sendSuccess } from '../utils/apiResponse.js';
import { asyncErrorHandler } from '../utils/asyncErrorHandler.js';
import { appError } from '../utils/globalError.js';
import type {
  ChangeStatusInput,
  CloseDealInput,
  CreatePropertyInput,
  ListPropertiesQuery,
  UpdatePropertyInput,
} from '../validators/property.validator.js';

function context(req: Request): SessionContextInfo {
  return { userAgent: req.get('user-agent'), ip: req.ip };
}

/** `validate` guarantees the param exists; this keeps the type honest without a `!`. */
function requireId(req: Request): string {
  const id = req.params['id'];
  if (id === undefined) throw appError('PROPERTY_NOT_FOUND');
  return id;
}

export const listProperties = asyncErrorHandler(async (req, res) => {
  const query = req.query as unknown as ListPropertiesQuery;

  const { items, total } = await propertyService.listProperties(query);

  sendSuccess(res, {
    data: {
      items: serializePropertyList(items),
      meta: buildPaginationMeta(query.page, query.limit, total),
    },
  });
});

export const getProperty = asyncErrorHandler(async (req, res) => {
  const property = await propertyService.getProperty(requireId(req));
  sendSuccess(res, { data: { property: serializePropertyDetail(property) } });
});

export const createProperty = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const input = req.body as CreatePropertyInput;

  const property = await propertyService.createProperty(input, user.id, context(req));

  sendSuccess(res, {
    statusCode: 201,
    message: 'Property added successfully',
    data: { property: serializePropertyDetail(property) },
  });
});

export const updateProperty = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const input = req.body as UpdatePropertyInput;

  const property = await propertyService.updateProperty(
    requireId(req),
    input,
    user.id,
    context(req),
  );

  sendSuccess(res, {
    message: 'Property updated successfully',
    data: { property: serializePropertyDetail(property) },
  });
});

export const changeStatus = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const input = req.body as ChangeStatusInput;

  const property = await propertyService.changeStatus(
    requireId(req),
    input,
    user.id,
    context(req),
  );

  sendSuccess(res, {
    message: `Status changed to ${input.status}`,
    data: { property: serializePropertyDetail(property) },
  });
});

export const closeDeal = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const input = req.body as CloseDealInput;

  const property = await propertyService.closeDeal(
    requireId(req),
    input,
    user.id,
    context(req),
  );

  sendSuccess(res, {
    message: 'Deal closed. Commission has been calculated.',
    data: { property: serializePropertyDetail(property) },
  });
});

export const setCommissionReceived = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);
  const { received } = req.body as { received: boolean };

  const property = await propertyService.setCommissionReceived(
    requireId(req),
    received,
    user.id,
    context(req),
  );

  sendSuccess(res, {
    message: received ? 'Commission marked as received' : 'Commission marked as pending',
    data: { property: serializePropertyDetail(property) },
  });
});

export const deleteProperty = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);

  await propertyService.deleteProperty(requireId(req), user.id, context(req));

  sendSuccess(res, { message: 'Property deleted. It can be restored if this was a mistake.' });
});

export const restoreProperty = asyncErrorHandler(async (req, res) => {
  const { user } = requireUser(req);

  const property = await propertyService.restoreProperty(
    requireId(req),
    user.id,
    context(req),
  );

  sendSuccess(res, {
    message: 'Property restored',
    data: { property: serializeProperty(property) },
  });
});

/**
 * The Kanban board.
 *
 * Cards use the same serialiser as list rows, plus the one figure the board needs that a
 * list row does not: how long the deal has sat where it is. That number is what turns a
 * column into a queue — a card that has not moved in three weeks should look different
 * from one that arrived yesterday.
 */
export const getPipeline = asyncErrorHandler(async (_req, res) => {
  const { columns, items, staleCutoff } = await pipelineService.getPipeline();

  sendSuccess(res, {
    data: {
      columns,
      items: Object.fromEntries(
        items.map(({ status, rows }) => [
          status,
          rows.map((property) => {
            const lastEvent = property.statusEvents[0];
            return {
              ...serializeProperty(property),
              daysInCurrentStatus: lastEvent
                ? Math.floor((Date.now() - lastEvent.createdAt.getTime()) / 86_400_000)
                : null,
              isStale: lastEvent ? lastEvent.createdAt < staleCutoff : false,
            };
          }),
        ]),
      ),
    },
  });
});

/**
 * A video's poster image.
 *
 * Keyed by the stored video id, never by a URL the caller supplies — the only address
 * this ever fetches is one the server built and saved itself, which is what keeps it
 * from being an SSRF. 204 covers both "provider has no poster" and "no such video":
 * indistinguishable to the UI, and neither is worth failing a page over.
 */
export const getVideoThumbnail = asyncErrorHandler(async (req, res) => {
  const { videoId } = req.params as { videoId: string };
  const thumbnail = await thumbnailService.getVideoThumbnail(videoId);

  if (!thumbnail) {
    res.status(204).end();
    return;
  }

  sendSuccess(res, { data: { thumbnail } });
});
