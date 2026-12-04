-- Исходящие письма (#464) и проекции журналов (#465): expand-only миграция.
-- Аддитивные колонки letters (подпись, отправка, причина закрытия, итог стадии,
-- проекция поручений/часов для серверной сортировки/итогов по I3), расширение
-- ролей вложений (`signed_scan`) и участников (`round`), справочник «Способы
-- отправки» (`delivery-method`) и системные атрибуты исходящего письма.

-- ===== Новые колонки letters =====

ALTER TABLE "letters" ADD COLUMN "stage_outcome" TEXT;
ALTER TABLE "letters" ADD COLUMN "signed_by_id" UUID;
ALTER TABLE "letters" ADD COLUMN "signed_at" TIMESTAMPTZ;
ALTER TABLE "letters" ADD COLUMN "sign_method" TEXT;
ALTER TABLE "letters" ADD COLUMN "sent_at" TIMESTAMPTZ;
ALTER TABLE "letters" ADD COLUMN "send_method_id" UUID;
ALTER TABLE "letters" ADD COLUMN "sent_to_emails" JSONB;
ALTER TABLE "letters" ADD COLUMN "send_note" TEXT;
ALTER TABLE "letters" ADD COLUMN "send_error" TEXT;
ALTER TABLE "letters" ADD COLUMN "closed_reason" TEXT;
ALTER TABLE "letters" ADD COLUMN "assignments_total" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "letters" ADD COLUMN "assignments_closed" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "letters" ADD COLUMN "assignments_spent_minutes" INTEGER NOT NULL DEFAULT 0;

-- Бэкфил stage_outcome из workflow_stages для уже существующих писем.
UPDATE "letters" l
SET "stage_outcome" = ws."outcome"
FROM "workflow_stages" ws
WHERE ws."id" = l."stage_id"
  AND ws."outcome" IS NOT NULL;

-- Ограничения целостности новых колонок.
ALTER TABLE "letters"
    ADD CONSTRAINT "letters_stage_outcome_check"
    CHECK ("stage_outcome" IS NULL OR "stage_outcome" IN ('success', 'cancelled', 'rejected'));

ALTER TABLE "letters"
    ADD CONSTRAINT "letters_sign_method_check"
    CHECK ("sign_method" IS NULL OR "sign_method" IN ('paper', 'esign'));

ALTER TABLE "letters"
    ADD CONSTRAINT "letters_send_note_length"
    CHECK ("send_note" IS NULL OR char_length("send_note") <= 1000);

ALTER TABLE "letters"
    ADD CONSTRAINT "letters_send_error_length"
    CHECK ("send_error" IS NULL OR char_length("send_error") <= 1000);

ALTER TABLE "letters"
    ADD CONSTRAINT "letters_closed_reason_length"
    CHECK ("closed_reason" IS NULL OR char_length("closed_reason") <= 2000);

-- Индексы для журналов исходящих, черновиков и сортировки по отправке.
CREATE INDEX "letters_sent_at_id_idx"
    ON "letters"("sent_at" DESC, "id");

CREATE INDEX "letters_created_by_direction_idx"
    ON "letters"("created_by", "direction");

CREATE INDEX "letters_signed_by_id_idx"
    ON "letters"("signed_by_id");

CREATE INDEX "letters_send_method_id_idx"
    ON "letters"("send_method_id");

-- ===== Расширение ролей вложений и участников =====

-- Роль `signed_scan` — скан подписанного на бумаге исходящего (прикладывает
-- канцелярия после регистрации перед отправкой по почте).
ALTER TABLE "letter_attachments" DROP CONSTRAINT "letter_attachments_role_check";
ALTER TABLE "letter_attachments"
    ADD CONSTRAINT "letter_attachments_role_check"
    CHECK ("role" IN ('main', 'body', 'body_pdf', 'attachment', 'source', 'signed_scan'));

CREATE UNIQUE INDEX "letter_attachments_one_signed_scan_key"
    ON "letter_attachments"("letter_id")
    WHERE "role" = 'signed_scan';

-- Роль `round` — производная роль участников маршрута/сбора исходящего
-- (согласующие, подписанты), даёт видимость черновика и доступ в чат.
ALTER TABLE "letter_participants" DROP CONSTRAINT "letter_participants_role_check";
ALTER TABLE "letter_participants"
    ADD CONSTRAINT "letter_participants_role_check"
    CHECK ("role" IN ('participant', 'observer', 'reader', 'task', 'round'));

-- ===== Справочник «Способы отправки» (delivery-method, I15) =====

INSERT INTO "dictionaries" ("id", "code", "name", "hierarchical", "is_system", "created_at", "updated_at")
VALUES (gen_random_uuid(), 'delivery-method', 'Способы отправки', false, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "dictionary_items" ("id", "dictionary_id", "code", "name", "sort_order", "created_at", "updated_at")
SELECT gen_random_uuid(), d."id", v."code", v."name", v."sort_order", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "dictionaries" d
CROSS JOIN (VALUES
    ('email', 'Электронная почта', 0),
    ('registered_mail', 'Заказным с уведомлением', 1),
    ('courier', 'Нарочным', 2),
    ('express', 'Курьером', 3)
) AS v("code", "name", "sort_order")
WHERE d."code" = 'delivery-method'
ON CONFLICT ("dictionary_id", "code") DO NOTHING;

-- ===== Системные атрибуты исходящего письма и значение компании (#464) =====
-- Детерминированные UUID совпадают с `OUTGOING_FIELD_IDS` в `@nodus/contracts`.
-- Безопасная вставка с обходом возможной коллизии уникального имени.

DO $$
DECLARE
  rec RECORD;
  free_name TEXT;
  suffix INT;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      ('00000000-0000-5000-a000-000000004641'::uuid, 'Подписанты исходящих', true, 100),
      ('00000000-0000-5000-a000-000000004642'::uuid, 'Согласующие', false, 101),
      ('00000000-0000-5000-a000-000000004643'::uuid, 'Подписанты', false, 102)
    ) AS t(sys_id, sys_name, is_comp, sort_no)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM "field_definitions" WHERE "id" = rec.sys_id) THEN
      free_name := rec.sys_name;
      suffix := 1;
      WHILE EXISTS (SELECT 1 FROM "field_definitions" WHERE lower(btrim("name")) = lower(free_name)) LOOP
        suffix := suffix + 1;
        free_name := rec.sys_name || ' ' || suffix::text;
      END LOOP;
      INSERT INTO "field_definitions"
        ("id", "number", "type", "name", "hint", "settings", "default_value",
         "report_indexed", "is_company", "sort_order", "created_by_id",
         "created_at", "updated_at")
      VALUES (rec.sys_id, nextval('field_definitions_number_seq'), 'users',
              free_name, NULL, '{}'::jsonb, NULL, false, rec.is_comp, rec.sort_no, NULL,
              CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT ("id") DO NOTHING;
    END IF;
  END LOOP;

  -- Значение компании «Подписанты исходящих» по умолчанию пустое; настраивается
  -- в «Автоматизация → Атрибуты».
  INSERT INTO "company_values" ("definition_id", "value", "updated_by_id", "updated_at")
  VALUES ('00000000-0000-5000-a000-000000004641'::uuid, '[]'::jsonb, NULL, CURRENT_TIMESTAMP)
  ON CONFLICT ("definition_id") DO NOTHING;

  -- Привязка атрибутов «Согласующие» и «Подписанты» к существующему типу
  -- `letter-outgoing` (на свежей БД привяжет и CatalogBootstrap).
  INSERT INTO "field_bindings" ("id", "definition_id", "target_kind", "target_id", "created_at")
  SELECT gen_random_uuid(), f.def_id, 'process_type', pt."id", CURRENT_TIMESTAMP
  FROM "process_types" pt
  CROSS JOIN (VALUES
    ('00000000-0000-5000-a000-000000004642'::uuid),
    ('00000000-0000-5000-a000-000000004643'::uuid)
  ) AS f(def_id)
  WHERE pt."code" = 'letter-outgoing'
  ON CONFLICT ("definition_id", "target_kind", "target_id") DO NOTHING;
END $$;
