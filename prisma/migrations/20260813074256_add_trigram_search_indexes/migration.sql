-- Trigram search indexes.
--
-- Hand-written because Prisma's schema language cannot express an operator class,
-- and `gin_trgm_ops` is the whole point: without it a `LIKE '%term%'` query does a
-- sequential scan on every row. With it, partial matches anywhere in the string use
-- an index.
--
-- Applies to the fields the search box actually queries: property title, the contact
-- person's name and phone, and the same for buyers. Bengali text works unchanged —
-- pg_trgm operates on characters, not English words, so "বসুন্ধরা" matches
-- "বসুন্ধরা আবাসিক এলাকা" the same way an English substring would.
--
-- Every statement is IF NOT EXISTS and the index names are fixed, so re-running this
-- migration is a no-op rather than an error.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ── properties ───────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS "properties_title_trgm_idx"
  ON "properties" USING GIN ("title" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "properties_contactName_trgm_idx"
  ON "properties" USING GIN ("contactName" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "properties_contactPhone_trgm_idx"
  ON "properties" USING GIN ("contactPhone" gin_trgm_ops);

-- Free-text notes are searched far less often but benefit from the same treatment
-- when they are, and the write cost is negligible at this data volume.
CREATE INDEX IF NOT EXISTS "properties_areaName_trgm_idx"
  ON "properties" USING GIN ("areaName" gin_trgm_ops);

-- ── buyers ───────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS "buyers_name_trgm_idx"
  ON "buyers" USING GIN ("name" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "buyers_phone_trgm_idx"
  ON "buyers" USING GIN ("phone" gin_trgm_ops);
