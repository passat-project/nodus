-- Опросы в чатах (#1121): статический опрос, варианты и голоса.
-- Новые таблицы; существующие данные не меняются. FK — с ON DELETE CASCADE:
-- удаление сообщения/опроса уносит варианты и голоса (след в аудите остаётся).
CREATE TABLE "message_polls" (
    "id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "question" TEXT NOT NULL,
    "multiple" BOOLEAN NOT NULL DEFAULT false,
    "anonymous" BOOLEAN NOT NULL DEFAULT false,
    "revote" BOOLEAN NOT NULL DEFAULT true,
    "closes_at" TIMESTAMPTZ,
    "closed_at" TIMESTAMPTZ,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "message_polls_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "message_polls_message_id_key" ON "message_polls"("message_id");

CREATE TABLE "message_poll_options" (
    "id" UUID NOT NULL,
    "poll_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "message_poll_options_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "message_poll_options_poll_id_sort_order_key"
    ON "message_poll_options"("poll_id", "sort_order");
CREATE INDEX "message_poll_options_poll_id_idx" ON "message_poll_options"("poll_id");

CREATE TABLE "message_poll_votes" (
    "poll_id" UUID NOT NULL,
    "option_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_poll_votes_pkey" PRIMARY KEY ("poll_id", "user_id", "option_id")
);

CREATE INDEX "message_poll_votes_option_id_idx" ON "message_poll_votes"("option_id");

ALTER TABLE "message_polls"
    ADD CONSTRAINT "message_polls_message_id_fkey"
    FOREIGN KEY ("message_id") REFERENCES "messages"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "message_poll_options"
    ADD CONSTRAINT "message_poll_options_poll_id_fkey"
    FOREIGN KEY ("poll_id") REFERENCES "message_polls"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "message_poll_votes"
    ADD CONSTRAINT "message_poll_votes_poll_id_fkey"
    FOREIGN KEY ("poll_id") REFERENCES "message_polls"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "message_poll_votes"
    ADD CONSTRAINT "message_poll_votes_option_id_fkey"
    FOREIGN KEY ("option_id") REFERENCES "message_poll_options"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
