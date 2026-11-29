-- История изменений отсутствий (#1097): append-only, снимки до/после.
-- Без FK на absences: запись об удалении переживает саму запись.
CREATE TABLE "absence_history" (
    "id" UUID NOT NULL,
    "absence_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "absence_history_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "absence_history_action_check" CHECK ("action" IN ('create', 'update', 'delete'))
);

CREATE INDEX "absence_history_user_created_idx" ON "absence_history"("user_id", "created_at" DESC);
CREATE INDEX "absence_history_created_idx" ON "absence_history"("created_at" DESC);
CREATE INDEX "absence_history_absence_id_idx" ON "absence_history"("absence_id");
