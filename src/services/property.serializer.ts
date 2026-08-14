import { AreaUnit } from '@prisma/client';
import { fromSqft } from '../utils/area.js';
import { formatPhoneForDisplay, toTelHref, toWhatsAppHref } from '../utils/phone.js';
import { serialize } from '../utils/money.js';
import { allowedNextStatuses } from './property.service.js';
import { youtubeThumbnailUrl } from '../utils/video.js';
import type { PropertyDetail, PropertyWithVideos } from './property.service.js';

/**
 * Converts a Prisma Property into its API shape.
 *
 * The reason this exists rather than returning rows directly: Prisma represents
 * NUMERIC columns as Decimal objects, and `JSON.stringify` renders those as
 * `{"s":1,"e":6,"d":[...]}` — useless to a client. The obvious fix, `Number(value)`,
 * reintroduces exactly the floating-point error the Decimal was protecting against.
 * So every amount is explicitly serialised to a **string** here, at the one boundary
 * where it leaves the server.
 */

function serializeVideo(video: PropertyWithVideos['videos'][number]) {
  return {
    id: video.id,
    url: video.url,
    provider: video.provider,
    embedUrl: video.embedUrl,
    label: video.label,
    sortOrder: video.sortOrder,
    /**
     * Present for YouTube only, and free — the poster path is derived from the video id
     * with no network call, so every list row can carry it.
     *
     * TikTok needs an oEmbed round trip and is fetched on demand from
     * `/properties/videos/:id/thumbnail`. Facebook publishes no thumbnail at all without
     * a registered app token, so it stays null and the UI shows its provider mark.
     */
    thumbnailUrl: youtubeThumbnailUrl(video.embedUrl),
  };
}

/** Common fields, shared by the list and detail shapes. */
function serializeBase(property: PropertyWithVideos) {
  const areaSqft = property.areaSqft;

  return {
    id: property.id,

    title: property.title,
    contactName: property.contactName,
    contactPhone: property.contactPhone,
    // Precomputed so the frontend does not reimplement Bangladeshi phone formatting.
    contactPhoneDisplay: formatPhoneForDisplay(property.contactPhone),
    contactPhoneTel: toTelHref(property.contactPhone),
    contactPhoneWhatsApp: toWhatsAppHref(property.contactPhone),
    altPhone: property.altPhone,
    altPhoneDisplay: property.altPhone ? formatPhoneForDisplay(property.altPhone) : null,

    type: property.type,
    status: property.status,

    // ── money: strings, always ──
    askingPrice: serialize(property.askingPrice),
    negotiatedPrice: serialize(property.negotiatedPrice),
    finalSalePrice: serialize(property.finalSalePrice),
    commissionRate: property.commissionRate.toFixed(2),
    commissionAmount: serialize(property.commissionAmount),
    commissionReceived: property.commissionReceived,
    commissionReceivedAt: property.commissionReceivedAt,

    /**
     * What the commission would be at the current asking price. Clearly a projection,
     * not income — the dashboard labels it as such. Computed here so list rows can
     * show it without a second request.
     */
    projectedCommission:
      property.commissionAmount === null && property.askingPrice !== null
        ? serialize(property.askingPrice.times(property.commissionRate).dividedBy(100))
        : null,

    // ── area ──
    area: property.area?.toString() ?? null,
    areaUnit: property.areaUnit,
    areaSqft: areaSqft?.toFixed(2) ?? null,
    // The same size in the units a Bangladeshi seller is most likely to quote, so the
    // UI can show "3 katha (2,160 sqft)" without doing the conversion itself.
    areaInKatha: areaSqft
      ? (fromSqft(areaSqft.toString(), AreaUnit.KATHA)?.toFixed(3) ?? null)
      : null,

    division: property.division,
    district: property.district,
    upazila: property.upazila,
    areaName: property.areaName,
    addressLine: property.addressLine,
    landmark: property.landmark,

    bedrooms: property.bedrooms,
    bathrooms: property.bathrooms,
    floorNo: property.floorNo,
    totalFloors: property.totalFloors,
    facing: property.facing,
    isReadyToMove: property.isReadyToMove,

    sourceUrl: property.sourceUrl,
    sourcePlatform: property.sourcePlatform,

    notes: property.notes,
    tags: property.tags,

    videos: property.videos.map(serializeVideo),
    videoCount: property.videos.length,

    closedAt: property.closedAt,
    createdAt: property.createdAt,
    updatedAt: property.updatedAt,
  };
}

export function serializeProperty(property: PropertyWithVideos) {
  return serializeBase(property);
}

export function serializePropertyList(properties: PropertyWithVideos[]) {
  return properties.map(serializeBase);
}

/**
 * The detail shape: everything above, plus the timeline, linked buyers, and the set
 * of statuses this record can legally move to next.
 *
 * `allowedNextStatuses` is sent rather than reimplemented in the frontend, so the
 * stepper can only ever offer transitions the API will actually accept.
 */
export function serializePropertyDetail(property: PropertyDetail) {
  const now = Date.now();
  const lastEvent = property.statusEvents[0];
  const daysInCurrentStatus = lastEvent
    ? Math.floor((now - lastEvent.createdAt.getTime()) / 86_400_000)
    : null;

  return {
    ...serializeBase(property),

    allowedNextStatuses: allowedNextStatuses(property.status),
    daysInCurrentStatus,

    statusEvents: property.statusEvents.map((event) => ({
      id: event.id,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      note: event.note,
      createdAt: event.createdAt,
    })),

    inquiries: property.inquiries.map((inquiry) => ({
      id: inquiry.id,
      status: inquiry.status,
      offeredPrice: serialize(inquiry.offeredPrice),
      visitedAt: inquiry.visitedAt,
      notes: inquiry.notes,
      createdAt: inquiry.createdAt,
      buyer: {
        id: inquiry.buyer.id,
        name: inquiry.buyer.name,
        phone: inquiry.buyer.phone,
        phoneDisplay: formatPhoneForDisplay(inquiry.buyer.phone),
        status: inquiry.buyer.status,
      },
    })),
  };
}
