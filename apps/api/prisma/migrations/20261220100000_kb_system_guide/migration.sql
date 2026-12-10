-- Системная база знаний «Руководство по Nodus» (#1209): защита от ручных правок и автообновление при старте API.
ALTER TABLE "kb_spaces" ADD COLUMN IF NOT EXISTS "is_system" BOOLEAN NOT NULL DEFAULT false;

UPDATE "kb_spaces"
   SET "is_system" = true
 WHERE "id" = '00000000-0000-4000-8000-00000000b001'::uuid
    OR "slug" = 'rukovodstvo-po-nodus';
