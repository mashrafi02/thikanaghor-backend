-- Phones become rows.
--
-- `properties.contactPhone` + `properties.altPhone` (and the buyer equivalents) capped
-- contacts at two, and a bare string had nowhere to record whether a number was a mobile
-- or a landline. That distinction is load-bearing: a WhatsApp link on a landline is a
-- dead link, so the app must know which it is without re-parsing on every render.
--
-- **Order matters here.** Prisma's generated migration drops the old columns immediately,
-- which would destroy every number in the database. The backfill below therefore runs
-- between the CREATE and the DROP, and this file is hand-written for that reason — do not
-- regenerate it.
--
-- Existing data is preserved exactly: the primary number becomes sortOrder 0, the
-- alternate becomes sortOrder 1, and `kind` is derived from the numbering plan (every
-- Bangladeshi mobile NSN begins with 1, so anything else is a landline). That rule is the
-- same one utils/phone.ts applies, restated in SQL because the migration cannot call it.

-- ── new shape ────────────────────────────────────────────────────────────────

CREATE TYPE "PhoneKind" AS ENUM ('MOBILE', 'LANDLINE');

CREATE TABLE "property_phones" (
    "id" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "kind" "PhoneKind" NOT NULL DEFAULT 'MOBILE',
    "label" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "property_phones_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "buyer_phones" (
    "id" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "kind" "PhoneKind" NOT NULL DEFAULT 'MOBILE',
    "label" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "buyer_phones_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "property_phones_propertyId_sortOrder_idx" ON "property_phones"("propertyId", "sortOrder");
CREATE INDEX "property_phones_number_idx" ON "property_phones"("number");
CREATE INDEX "buyer_phones_buyerId_sortOrder_idx" ON "buyer_phones"("buyerId", "sortOrder");
CREATE INDEX "buyer_phones_number_idx" ON "buyer_phones"("number");

ALTER TABLE "property_phones" ADD CONSTRAINT "property_phones_propertyId_fkey"
  FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "buyer_phones" ADD CONSTRAINT "buyer_phones_buyerId_fkey"
  FOREIGN KEY ("buyerId") REFERENCES "buyers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── backfill, before anything is dropped ─────────────────────────────────────

-- gen_random_uuid() is built in from Postgres 13; no extension needed.
INSERT INTO "property_phones" ("id", "propertyId", "number", "kind", "sortOrder", "createdAt")
SELECT gen_random_uuid(), p."id", p."contactPhone",
       CASE WHEN substring(p."contactPhone" from 5 for 1) = '1' THEN 'MOBILE'::"PhoneKind"
            ELSE 'LANDLINE'::"PhoneKind" END,
       0, p."createdAt"
FROM "properties" p
WHERE p."contactPhone" IS NOT NULL AND p."contactPhone" <> '';

INSERT INTO "property_phones" ("id", "propertyId", "number", "kind", "sortOrder", "createdAt")
SELECT gen_random_uuid(), p."id", p."altPhone",
       CASE WHEN substring(p."altPhone" from 5 for 1) = '1' THEN 'MOBILE'::"PhoneKind"
            ELSE 'LANDLINE'::"PhoneKind" END,
       1, p."createdAt"
FROM "properties" p
WHERE p."altPhone" IS NOT NULL AND p."altPhone" <> '';

INSERT INTO "buyer_phones" ("id", "buyerId", "number", "kind", "sortOrder", "createdAt")
SELECT gen_random_uuid(), b."id", b."phone",
       CASE WHEN substring(b."phone" from 5 for 1) = '1' THEN 'MOBILE'::"PhoneKind"
            ELSE 'LANDLINE'::"PhoneKind" END,
       0, b."createdAt"
FROM "buyers" b
WHERE b."phone" IS NOT NULL AND b."phone" <> '';

INSERT INTO "buyer_phones" ("id", "buyerId", "number", "kind", "sortOrder", "createdAt")
SELECT gen_random_uuid(), b."id", b."altPhone",
       CASE WHEN substring(b."altPhone" from 5 for 1) = '1' THEN 'MOBILE'::"PhoneKind"
            ELSE 'LANDLINE'::"PhoneKind" END,
       1, b."createdAt"
FROM "buyers" b
WHERE b."altPhone" IS NOT NULL AND b."altPhone" <> '';

-- Refuses to continue if anything was left behind. A migration that silently loses
-- contact details is the worst possible outcome, and it would not be noticed for weeks.
DO $$
DECLARE
  missing_properties INT;
  missing_buyers INT;
BEGIN
  SELECT count(*) INTO missing_properties
  FROM "properties" p
  WHERE p."contactPhone" IS NOT NULL AND p."contactPhone" <> ''
    AND NOT EXISTS (SELECT 1 FROM "property_phones" pp WHERE pp."propertyId" = p."id");

  SELECT count(*) INTO missing_buyers
  FROM "buyers" b
  WHERE b."phone" IS NOT NULL AND b."phone" <> ''
    AND NOT EXISTS (SELECT 1 FROM "buyer_phones" bp WHERE bp."buyerId" = b."id");

  IF missing_properties > 0 OR missing_buyers > 0 THEN
    RAISE EXCEPTION 'phone backfill incomplete: % properties, % buyers left without a phone row',
      missing_properties, missing_buyers;
  END IF;
END $$;

-- ── retire the old shape ─────────────────────────────────────────────────────

DROP INDEX IF EXISTS "properties_contactPhone_trgm_idx";
DROP INDEX IF EXISTS "buyers_phone_trgm_idx";

ALTER TABLE "properties" DROP COLUMN "contactPhone", DROP COLUMN "altPhone";
ALTER TABLE "buyers" DROP COLUMN "phone", DROP COLUMN "altPhone";

-- Search moved with the data. Same gin_trgm_ops treatment as the columns it replaces —
-- without it, a partial phone match sequentially scans every row.
CREATE INDEX IF NOT EXISTS "property_phones_number_trgm_idx"
  ON "property_phones" USING GIN ("number" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "buyer_phones_number_trgm_idx"
  ON "buyer_phones" USING GIN ("number" gin_trgm_ops);
