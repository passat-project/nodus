-- Модуль «Календарь — Встречи, приглашения, повторения и напоминания» (#471, эпик #475):
-- 1. Expand-колонка `resource_bookings.event_occurrence_start` для точной привязки броней к вхождениям серий.
-- 2. Таблицы `calendar_events`, `calendar_event_attendees`, `calendar_event_exceptions`, `calendar_reminders`.

-- 1. Связь брони с конкретным вхождением серии встречи.
ALTER TABLE "resource_bookings"
    ADD COLUMN "event_occurrence_start" TIMESTAMPTZ;

CREATE INDEX "resource_bookings_event_id_event_occurrence_start_idx"
    ON "resource_bookings"("event_id", "event_occurrence_start");

-- 2. Встречи и серии повторяющихся встреч.
CREATE TABLE "calendar_events" (
    "id" UUID NOT NULL,
    "organizer_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "starts_at" TIMESTAMPTZ NOT NULL,
    "ends_at" TIMESTAMPTZ NOT NULL,
    "all_day" BOOLEAN NOT NULL DEFAULT false,
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'Europe/Minsk',
    "recurrence_json" JSONB,
    "recurrence_until" TIMESTAMPTZ,
    "series_root_id" UUID,
    "is_company_event" BOOLEAN NOT NULL DEFAULT false,
    "visibility" VARCHAR(16) NOT NULL DEFAULT 'default',
    "reminder_minutes" SMALLINT[] NOT NULL DEFAULT ARRAY[15]::SMALLINT[],
    "resources_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "conversation_id" UUID,
    "cancelled_at" TIMESTAMPTZ,
    "cancelled_by_id" UUID,
    "cancellation_reason" VARCHAR(500),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "calendar_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "calendar_events_range_check" CHECK ("ends_at" > "starts_at"),
    CONSTRAINT "calendar_events_visibility_check" CHECK ("visibility" IN ('default', 'private')),
    CONSTRAINT "calendar_events_company_not_private_check" CHECK (
        NOT ("is_company_event" AND "visibility" = 'private')
    ),
    CONSTRAINT "calendar_events_reminders_limit_check" CHECK (cardinality("reminder_minutes") <= 3)
);

CREATE INDEX "calendar_events_organizer_id_starts_at_idx"
    ON "calendar_events"("organizer_id", "starts_at");
CREATE INDEX "calendar_events_series_root_id_idx"
    ON "calendar_events"("series_root_id");
CREATE INDEX "calendar_events_conversation_id_idx"
    ON "calendar_events"("conversation_id");
CREATE INDEX "calendar_events_active_window_idx"
    ON "calendar_events"("starts_at", "ends_at")
    WHERE "cancelled_at" IS NULL;
CREATE INDEX "calendar_events_active_recurrence_idx"
    ON "calendar_events"("recurrence_until")
    WHERE "recurrence_json" IS NOT NULL AND "cancelled_at" IS NULL;
CREATE INDEX "calendar_events_company_active_idx"
    ON "calendar_events"("is_company_event", "starts_at")
    WHERE "is_company_event" = true AND "cancelled_at" IS NULL;

-- 3. Участники встреч и базовые ответы RSVP.
CREATE TABLE "calendar_event_attendees" (
    "event_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "rsvp_status" VARCHAR(16) NOT NULL DEFAULT 'pending',
    "rsvp_comment" VARCHAR(300),
    "responded_at" TIMESTAMPTZ,

    CONSTRAINT "calendar_event_attendees_pkey" PRIMARY KEY ("event_id", "user_id"),
    CONSTRAINT "calendar_event_attendees_rsvp_check" CHECK (
        "rsvp_status" IN ('pending', 'accepted', 'tentative', 'declined')
    )
);

CREATE INDEX "calendar_event_attendees_user_id_event_id_idx"
    ON "calendar_event_attendees"("user_id", "event_id");

ALTER TABLE "calendar_event_attendees"
    ADD CONSTRAINT "calendar_event_attendees_event_id_fkey"
    FOREIGN KEY ("event_id") REFERENCES "calendar_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 4. Исключения отдельных вхождений повторяющихся встреч.
CREATE TABLE "calendar_event_exceptions" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "occurrence_start" TIMESTAMPTZ NOT NULL,
    "is_cancelled" BOOLEAN NOT NULL DEFAULT false,
    "cancelled_at" TIMESTAMPTZ,
    "cancellation_reason" VARCHAR(500),
    "override_title" VARCHAR(200),
    "override_description" TEXT,
    "override_description_set" BOOLEAN NOT NULL DEFAULT false,
    "override_all_day" BOOLEAN,
    "override_starts_at" TIMESTAMPTZ,
    "override_ends_at" TIMESTAMPTZ,
    "override_visibility" VARCHAR(16),
    "override_is_company_event" BOOLEAN,
    "override_reminder_minutes" SMALLINT[] NOT NULL DEFAULT ARRAY[]::SMALLINT[],
    "override_reminders_set" BOOLEAN NOT NULL DEFAULT false,
    "override_attendee_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "override_attendees_set" BOOLEAN NOT NULL DEFAULT false,
    "override_resources_json" JSONB,
    "skipped_resource_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "detached_resource_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "override_rsvp_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "calendar_event_exceptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "calendar_event_exceptions_override_range_check" CHECK (
        ("override_starts_at" IS NULL AND "override_ends_at" IS NULL)
        OR ("override_starts_at" IS NOT NULL AND "override_ends_at" IS NOT NULL AND "override_ends_at" > "override_starts_at")
    ),
    CONSTRAINT "calendar_event_exceptions_override_visibility_check" CHECK (
        "override_visibility" IS NULL OR "override_visibility" IN ('default', 'private')
    ),
    CONSTRAINT "calendar_event_exceptions_override_reminders_limit_check" CHECK (
        cardinality("override_reminder_minutes") <= 3
    )
);

CREATE UNIQUE INDEX "calendar_event_exceptions_event_id_occurrence_start_key"
    ON "calendar_event_exceptions"("event_id", "occurrence_start");
CREATE INDEX "calendar_event_exceptions_override_starts_at_idx"
    ON "calendar_event_exceptions"("override_starts_at");

ALTER TABLE "calendar_event_exceptions"
    ADD CONSTRAINT "calendar_event_exceptions_event_id_fkey"
    FOREIGN KEY ("event_id") REFERENCES "calendar_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 5. Надёжные напоминания (Postgres + BullMQ sweeper `FOR UPDATE SKIP LOCKED`).
CREATE TABLE "calendar_reminders" (
    "id" UUID NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "entity_id" UUID NOT NULL,
    "occurrence_start" TIMESTAMPTZ NOT NULL,
    "user_id" UUID NOT NULL,
    "due_at" TIMESTAMPTZ NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'pending',
    "idempotency_key" VARCHAR(160) NOT NULL,
    "sent_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_reminders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "calendar_reminders_kind_check" CHECK (
        "kind" IN ('meeting_reminder', 'booking_return_due')
    ),
    CONSTRAINT "calendar_reminders_status_check" CHECK (
        "status" IN ('pending', 'sent', 'cancelled')
    )
);

CREATE UNIQUE INDEX "calendar_reminders_idempotency_key_key"
    ON "calendar_reminders"("idempotency_key");
CREATE INDEX "calendar_reminders_entity_id_status_idx"
    ON "calendar_reminders"("entity_id", "status");
CREATE INDEX "calendar_reminders_due_idx"
    ON "calendar_reminders"("due_at")
    WHERE "status" = 'pending';
