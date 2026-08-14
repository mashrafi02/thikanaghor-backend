import { serialize } from '../utils/money.js';
import { formatPhoneForDisplay, toTelHref, toWhatsAppHref } from '../utils/phone.js';
import type { BuyerWithInquiries, PropertyMatch } from './buyer.service.js';
import { serializeProperty } from './property.serializer.js';

/** Same contract as the property serializer: Decimals leave as strings, never numbers. */

export function serializeBuyer(buyer: BuyerWithInquiries) {
  return {
    id: buyer.id,
    name: buyer.name,

    phone: buyer.phone,
    phoneDisplay: formatPhoneForDisplay(buyer.phone),
    phoneTel: toTelHref(buyer.phone),
    phoneWhatsApp: toWhatsAppHref(buyer.phone),
    altPhone: buyer.altPhone,
    altPhoneDisplay: buyer.altPhone ? formatPhoneForDisplay(buyer.altPhone) : null,

    budgetMin: serialize(buyer.budgetMin),
    budgetMax: serialize(buyer.budgetMax),

    preferredTypes: buyer.preferredTypes,
    preferredAreas: buyer.preferredAreas,

    status: buyer.status,
    notes: buyer.notes,

    inquiryCount: buyer.inquiries.length,
    inquiries: buyer.inquiries.map((inquiry) => ({
      id: inquiry.id,
      status: inquiry.status,
      offeredPrice: serialize(inquiry.offeredPrice),
      visitedAt: inquiry.visitedAt,
      notes: inquiry.notes,
      createdAt: inquiry.createdAt,
      property: {
        id: inquiry.property.id,
        title: inquiry.property.title,
        type: inquiry.property.type,
        status: inquiry.property.status,
        askingPrice: serialize(inquiry.property.askingPrice),
      },
    })),

    createdAt: buyer.createdAt,
    updatedAt: buyer.updatedAt,
  };
}

export function serializeBuyerList(buyers: BuyerWithInquiries[]) {
  return buyers.map(serializeBuyer);
}

/**
 * A match carries its score and the reasons behind it. Showing "within budget,
 * preferred area (Uttara)" rather than a bare number makes the suggestion
 * something the user can judge instead of just trust.
 */
export function serializeMatches(matches: PropertyMatch[]) {
  return matches.map((match) => ({
    ...serializeProperty(match.property),
    matchScore: match.score,
    matchReasons: match.reasons,
  }));
}
