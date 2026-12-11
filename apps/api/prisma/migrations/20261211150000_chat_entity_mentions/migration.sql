-- Аддитивная миграция проекции упоминаний сущностей и обратных ссылок (#1395).
-- Откат безопасен без потери данных чата (таблица — производная проекция).
CREATE TABLE "message_entity_mentions" (
    "id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "thread_root_id" UUID,
    "author_id" UUID NOT NULL,
    "entity_kind" VARCHAR(32) NOT NULL,
    "entity_id" UUID NOT NULL,
    "source" VARCHAR(16) NOT NULL DEFAULT 'manual',
    "created_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "message_entity_mentions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "message_entity_mentions_message_id_entity_kind_entity_id_key"
    ON "message_entity_mentions"("message_id", "entity_kind", "entity_id");

CREATE INDEX "message_entity_mentions_entity_kind_entity_id_created_at_me_idx"
    ON "message_entity_mentions"("entity_kind", "entity_id", "created_at" DESC, "message_id" DESC);

CREATE INDEX "message_entity_mentions_conversation_id_idx"
    ON "message_entity_mentions"("conversation_id");

ALTER TABLE "message_entity_mentions"
    ADD CONSTRAINT "message_entity_mentions_message_id_fkey"
    FOREIGN KEY ("message_id") REFERENCES "messages"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
