-- Модуль «Календарь — Ресурсы компании» (#470, эпик #475, ADR-0067):
-- таблицы resource_types, resources, resource_booking_series, resource_bookings;
-- расширение btree_gist и EXCLUDE USING gist (защита от двойного бронирования с пулом quantity 1..50);
-- расширение field_bindings_target_kind_check значением 'resource_type';
-- фичефлаг calendar, права роли admin и безопасный посев 4 стартовых типов ресурсов + 4 атрибутов для Автомобилей.

-- 1. Расширение btree_gist для составного EXCLUDE (uuid =, smallint =, tstzrange &&).
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 2. Типы ресурсов компании (настраиваются в «Автоматизация → Ресурсы»).
CREATE TABLE "resource_types" (
    "id" UUID NOT NULL,
    "code" TEXT,
    "customized_at" TIMESTAMPTZ,
    "catalog_revision" INTEGER NOT NULL DEFAULT 1,
    "name" VARCHAR(100) NOT NULL,
    "icon" VARCHAR(40) NOT NULL DEFAULT 'Box',
    "color" VARCHAR(24) NOT NULL DEFAULT 'slate',
    "default_scale" VARCHAR(16) NOT NULL DEFAULT 'day',
    "allow_open_ended" BOOLEAN NOT NULL DEFAULT false,
    "allow_quantity_pool" BOOLEAN NOT NULL DEFAULT false,
    "bookable_in_meeting" BOOLEAN NOT NULL DEFAULT false,
    "requires_approval" BOOLEAN NOT NULL DEFAULT false,
    "linked_resource_type_id" UUID,
    "linked_resource_optional" BOOLEAN NOT NULL DEFAULT true,
    "form_json" JSONB NOT NULL DEFAULT '{"fields":[]}'::jsonb,
    "access_json" JSONB NOT NULL DEFAULT '{"book":{"mode":"all"},"manageResources":{"mode":"restricted","roleIds":[],"departmentIds":[],"userIds":[]}}'::jsonb,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMPTZ,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "resource_types_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "resource_types_default_scale_check" CHECK ("default_scale" IN ('day', 'week', 'month')),
    CONSTRAINT "resource_types_linked_self_check" CHECK (
        "linked_resource_type_id" IS NULL OR "linked_resource_type_id" <> "id"
    )
);

CREATE UNIQUE INDEX "resource_types_code_key" ON "resource_types"("code");
CREATE UNIQUE INDEX "resource_types_unique_active_name_idx"
    ON "resource_types"(lower(btrim("name")))
    WHERE "archived_at" IS NULL;
CREATE INDEX "resource_types_linked_resource_type_id_idx" ON "resource_types"("linked_resource_type_id");
CREATE INDEX "resource_types_archived_at_sort_order_idx" ON "resource_types"("archived_at", "sort_order");

ALTER TABLE "resource_types" ADD CONSTRAINT "resource_types_linked_resource_type_id_fkey"
    FOREIGN KEY ("linked_resource_type_id") REFERENCES "resource_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 3. Конкретные ресурсы компании (наполняются в «Календарь → Ресурсы»).
CREATE TABLE "resources" (
    "id" UUID NOT NULL,
    "type_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "subtitle" VARCHAR(160),
    "description" TEXT,
    "color" VARCHAR(24),
    "quantity" SMALLINT NOT NULL DEFAULT 1,
    "owner_user_id" UUID,
    "status" VARCHAR(24) NOT NULL DEFAULT 'available',
    "status_reason" VARCHAR(300),
    "unavailable_until" TIMESTAMPTZ,
    "archived_at" TIMESTAMPTZ,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "resources_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "resources_quantity_check" CHECK ("quantity" BETWEEN 1 AND 50),
    CONSTRAINT "resources_status_check" CHECK ("status" IN ('available', 'maintenance', 'archived'))
);

CREATE INDEX "resources_type_id_idx" ON "resources"("type_id");
CREATE INDEX "resources_owner_user_id_idx" ON "resources"("owner_user_id");
CREATE INDEX "resources_type_id_status_sort_order_idx" ON "resources"("type_id", "status", "sort_order");

ALTER TABLE "resources" ADD CONSTRAINT "resources_type_id_fkey"
    FOREIGN KEY ("type_id") REFERENCES "resource_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 4. Метаданные серий повторяющихся бронирований.
CREATE TABLE "resource_booking_series" (
    "id" UUID NOT NULL,
    "resource_id" UUID NOT NULL,
    "linked_resource_id" UUID,
    "holder_user_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "recurrence_json" JSONB NOT NULL,
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'Europe/Minsk',
    "starts_at" TIMESTAMPTZ NOT NULL,
    "duration_minutes" INTEGER NOT NULL,
    "until_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "resource_booking_series_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "resource_booking_series_duration_check" CHECK ("duration_minutes" > 0)
);

CREATE INDEX "resource_booking_series_resource_id_idx" ON "resource_booking_series"("resource_id");
CREATE INDEX "resource_booking_series_linked_resource_id_idx" ON "resource_booking_series"("linked_resource_id");
CREATE INDEX "resource_booking_series_holder_user_id_idx" ON "resource_booking_series"("holder_user_id");

ALTER TABLE "resource_booking_series" ADD CONSTRAINT "resource_booking_series_resource_id_fkey"
    FOREIGN KEY ("resource_id") REFERENCES "resources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "resource_booking_series" ADD CONSTRAINT "resource_booking_series_linked_resource_id_fkey"
    FOREIGN KEY ("linked_resource_id") REFERENCES "resources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 5. Бронирования и временное владение ресурсами (защита от двойной брони на уровне БД).
CREATE TABLE "resource_bookings" (
    "id" UUID NOT NULL,
    "resource_id" UUID NOT NULL,
    "series_id" UUID,
    "event_id" UUID,
    "linked_parent_booking_id" UUID,
    "holder_user_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "comment" TEXT,
    "starts_at" TIMESTAMPTZ NOT NULL,
    "ends_at" TIMESTAMPTZ,
    "slot_index" SMALLINT NOT NULL DEFAULT 0,
    "status" VARCHAR(24) NOT NULL DEFAULT 'confirmed',
    "hide_details" BOOLEAN NOT NULL DEFAULT false,
    "custom_fields" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ,
    "decision_reason" VARCHAR(500),
    "returned_at" TIMESTAMPTZ,
    "returned_by_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "resource_bookings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "resource_bookings_range_check" CHECK ("ends_at" IS NULL OR "ends_at" > "starts_at"),
    CONSTRAINT "resource_bookings_slot_index_check" CHECK ("slot_index" >= 0),
    CONSTRAINT "resource_bookings_status_check" CHECK (
        "status" IN ('pending', 'confirmed', 'returned', 'rejected', 'cancelled')
    ),
    CONSTRAINT "resource_bookings_returned_ends_at_check" CHECK (
        "status" <> 'returned' OR "ends_at" IS NOT NULL
    ),
    CONSTRAINT "resource_bookings_no_overlap_excl" EXCLUDE USING gist (
        "resource_id" WITH =,
        "slot_index" WITH =,
        tstzrange("starts_at", COALESCE("ends_at", 'infinity'::timestamptz), '[)') WITH &&
    ) WHERE ("status" IN ('pending', 'confirmed'))
);

CREATE INDEX "resource_bookings_series_id_idx" ON "resource_bookings"("series_id");
CREATE INDEX "resource_bookings_event_id_idx" ON "resource_bookings"("event_id");
CREATE INDEX "resource_bookings_linked_parent_booking_id_idx" ON "resource_bookings"("linked_parent_booking_id");
CREATE INDEX "resource_bookings_resource_id_starts_at_idx" ON "resource_bookings"("resource_id", "starts_at");
CREATE INDEX "resource_bookings_holder_user_id_starts_at_idx" ON "resource_bookings"("holder_user_id", "starts_at");
CREATE INDEX "resource_bookings_active_status_ends_at_idx"
    ON "resource_bookings"("status", "ends_at")
    WHERE "status" IN ('pending', 'confirmed');
-- Индекс под оконный запрос диаграммы Ганта (`findInWindow`: включает `'returned'`).
CREATE INDEX "resource_bookings_window_idx"
    ON "resource_bookings"("ends_at" NULLS FIRST, "starts_at")
    WHERE "status" NOT IN ('cancelled', 'rejected');
CREATE INDEX "resource_bookings_custom_fields_gin"
    ON "resource_bookings" USING GIN ("custom_fields" jsonb_path_ops);

ALTER TABLE "resource_bookings" ADD CONSTRAINT "resource_bookings_resource_id_fkey"
    FOREIGN KEY ("resource_id") REFERENCES "resources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "resource_bookings" ADD CONSTRAINT "resource_bookings_series_id_fkey"
    FOREIGN KEY ("series_id") REFERENCES "resource_booking_series"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "resource_bookings" ADD CONSTRAINT "resource_bookings_linked_parent_booking_id_fkey"
    FOREIGN KEY ("linked_parent_booking_id") REFERENCES "resource_bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 6. Расширение CHECK-ограничения привязок портальных Атрибутов под `resource_type`.
ALTER TABLE "field_bindings" DROP CONSTRAINT "field_bindings_target_kind_check";
ALTER TABLE "field_bindings"
    ADD CONSTRAINT "field_bindings_target_kind_check"
    CHECK ("target_kind" IN ('process_type', 'project_type', 'node_kind', 'registry_kind', 'resource_type'));

-- 7. Фичефлаг модуля `calendar` (I10): включается по умолчанию, сохраняя ручное выключение.
INSERT INTO "feature_flags" ("key", "enabled", "scope", "created_at", "updated_at")
VALUES ('calendar', true, 'global', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;

-- 8. Права модуля `calendar` для системной роли «Администратор».
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p."permission" FROM "roles" r
CROSS JOIN (VALUES ('calendar.manage_all'), ('calendar.company_events')) AS p("permission")
WHERE r."code" = 'admin'
ON CONFLICT ("role_id", "permission") DO NOTHING;

-- 9. Стартовый каталог 4 типов ресурсов (ON CONFLICT (code) DO NOTHING).
-- Порядок вставки: drivers до vehicles, чтобы vehicles сразу ссылался на drivers.
INSERT INTO "resource_types" (
    "id", "code", "name", "icon", "color", "default_scale",
    "allow_open_ended", "allow_quantity_pool", "bookable_in_meeting", "requires_approval",
    "linked_resource_type_id", "linked_resource_optional",
    "sort_order", "created_at", "updated_at"
)
VALUES (
    '47000000-0000-4000-8000-000000000003'::uuid,
    'drivers', 'Водители', 'UserCheck', 'amber', 'day',
    false, false, false, false,
    NULL, true,
    3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "resource_types" (
    "id", "code", "name", "icon", "color", "default_scale",
    "allow_open_ended", "allow_quantity_pool", "bookable_in_meeting", "requires_approval",
    "linked_resource_type_id", "linked_resource_optional",
    "sort_order", "created_at", "updated_at"
)
VALUES
(
    '47000000-0000-4000-8000-000000000001'::uuid,
    'meeting_rooms', 'Переговорные', 'DoorOpen', 'emerald', 'day',
    false, false, true, false,
    NULL, true,
    1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
),
(
    '47000000-0000-4000-8000-000000000002'::uuid,
    'vehicles', 'Автомобили', 'Car', 'blue', 'day',
    false, false, false, false,
    (SELECT "id" FROM "resource_types" WHERE "code" = 'drivers' LIMIT 1), true,
    2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
),
(
    '47000000-0000-4000-8000-000000000004'::uuid,
    'equipment', 'Техника и инвентарь', 'Package', 'violet', 'month',
    true, true, false, false,
    NULL, true,
    4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
)
ON CONFLICT ("code") DO NOTHING;

-- 10. Безопасный посев 4 портальных Атрибутов для формы «Автомобили» с защитой от коллизий имён (Р6).
DO $$
DECLARE
    v_vehicles_id UUID;
    v_customized TIMESTAMPTZ;
    v_existing_fields JSONB;
    v_form_fields JSONB := '[]'::jsonb;
    v_rec RECORD;
    v_found_id UUID;
    v_found_type TEXT;
    v_found_is_company BOOLEAN;
    v_alt_name TEXT;
    v_alt_id UUID;
    v_alt_type TEXT;
    v_alt_is_company BOOLEAN;
    v_field_id UUID;
BEGIN
    SELECT "id", "customized_at", COALESCE("form_json"->'fields', '[]'::jsonb)
      INTO v_vehicles_id, v_customized, v_existing_fields
      FROM "resource_types"
     WHERE "code" = 'vehicles'
     LIMIT 1;

    IF v_vehicles_id IS NULL OR v_customized IS NOT NULL OR jsonb_array_length(v_existing_fields) > 0 THEN
        RETURN;
    END IF;

    FOR v_rec IN
        SELECT * FROM (VALUES
            (1, 'Куда (адрес)', 'text',    'required', 'full'),
            (2, 'Цель поездки', 'text',    'optional', 'full'),
            (3, 'Пассажиры',    'users',   'optional', 'half'),
            (4, 'Проект',       'project', 'optional', 'half')
        ) AS spec(ord, base_name, want_type, slot_state, slot_width)
        ORDER BY ord
    LOOP
        v_field_id := NULL;
        v_found_id := NULL;
        v_found_type := NULL;
        v_found_is_company := false;
        SELECT "id", "type", "is_company"
          INTO v_found_id, v_found_type, v_found_is_company
          FROM "field_definitions"
         WHERE lower(btrim("name")) = lower(btrim(v_rec.base_name))
         LIMIT 1;

        IF v_found_id IS NOT NULL AND v_found_type = v_rec.want_type AND NOT v_found_is_company THEN
            v_field_id := v_found_id;
        ELSIF v_found_id IS NULL THEN
            v_field_id := gen_random_uuid();
            INSERT INTO "field_definitions" (
                "id", "number", "type", "name", "settings", "sort_order", "created_at", "updated_at"
            ) VALUES (
                v_field_id, nextval('field_definitions_number_seq'), v_rec.want_type,
                v_rec.base_name, '{}'::jsonb, 100 + v_rec.ord, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            );
        ELSE
            -- Коллизия имени с другим типом или глобальной переменной (`is_company = true`): пробуем суффикс « (поездка)».
            v_alt_name := v_rec.base_name || ' (поездка)';
            v_alt_id := NULL;
            v_alt_type := NULL;
            v_alt_is_company := false;
            SELECT "id", "type", "is_company"
              INTO v_alt_id, v_alt_type, v_alt_is_company
              FROM "field_definitions"
             WHERE lower(btrim("name")) = lower(btrim(v_alt_name))
             LIMIT 1;

            IF v_alt_id IS NOT NULL AND v_alt_type = v_rec.want_type AND NOT v_alt_is_company THEN
                v_field_id := v_alt_id;
            ELSIF v_alt_id IS NULL THEN
                v_field_id := gen_random_uuid();
                INSERT INTO "field_definitions" (
                    "id", "number", "type", "name", "settings", "sort_order", "created_at", "updated_at"
                ) VALUES (
                    v_field_id, nextval('field_definitions_number_seq'), v_rec.want_type,
                    v_alt_name, '{}'::jsonb, 100 + v_rec.ord, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                );
            ELSE
                -- И суффикс занят другим типом: добавляем 8-hex суффикс.
                v_field_id := gen_random_uuid();
                v_alt_name := v_rec.base_name || ' (поездка · ' || left(replace(v_field_id::text, '-', ''), 8) || ')';
                INSERT INTO "field_definitions" (
                    "id", "number", "type", "name", "settings", "sort_order", "created_at", "updated_at"
                ) VALUES (
                    v_field_id, nextval('field_definitions_number_seq'), v_rec.want_type,
                    v_alt_name, '{}'::jsonb, 100 + v_rec.ord, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                );
            END IF;
        END IF;

        INSERT INTO "field_bindings" ("id", "definition_id", "target_kind", "target_id", "created_at")
        VALUES (gen_random_uuid(), v_field_id, 'resource_type', v_vehicles_id, CURRENT_TIMESTAMP)
        ON CONFLICT ("definition_id", "target_kind", "target_id") DO NOTHING;

        v_form_fields := v_form_fields || jsonb_build_array(
            jsonb_build_object(
                'fieldId', v_field_id::text,
                'state', v_rec.slot_state,
                'width', v_rec.slot_width
            )
        );
    END LOOP;

    UPDATE "resource_types"
       SET "form_json" = jsonb_build_object('fields', v_form_fields),
           "updated_at" = CURRENT_TIMESTAMP
     WHERE "id" = v_vehicles_id;
END $$;
