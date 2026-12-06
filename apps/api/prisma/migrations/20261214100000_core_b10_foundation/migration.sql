-- Фундамент ядра под состояние полей на статусе, момент выдачи результата,
-- идемпотентный посев видов папок/реестров и режим «только добавление» с аннулированием строк (#557, ADR-0021, ADR-0037, ADR-0042).

-- 1. Поля «только чтение» на статусе маршрута (ADR-0037 п.4).
ALTER TABLE "workflow_stages"
  ADD COLUMN "read_only_fields" JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 2. Момент первого входа задачи в зону «результат выдан» + индекс для показателей папок.
ALTER TABLE "tasks"
  ADD COLUMN "result_issued_at" TIMESTAMPTZ;

CREATE INDEX "tasks_node_result_issued_idx"
  ON "tasks" ("node_id", "result_issued_at" DESC);

-- Бэкфилл момента выдачи для уже существующих выданных задач:
-- если в маршруте есть стадии с отметкой result_issued=true, выданной считается
-- стадия на/после самой ранней отмеченной по (sort_order, id), исключая cancelled/rejected;
-- иначе выданной считается закрытая с outcome='success'.
WITH marked_first AS (
  SELECT
    workflow_id,
    (ARRAY_AGG(sort_order ORDER BY sort_order ASC, id ASC))[1] AS first_sort,
    (ARRAY_AGG(id ORDER BY sort_order ASC, id ASC))[1] AS first_id
  FROM "workflow_stages"
  WHERE archived_at IS NULL AND result_issued = TRUE
  GROUP BY workflow_id
),
issued_stages AS (
  SELECT s.id
  FROM "workflow_stages" s
  LEFT JOIN marked_first m ON m.workflow_id = s.workflow_id
  WHERE s.archived_at IS NULL
    AND (
      (
        m.workflow_id IS NOT NULL
        AND (s.sort_order > m.first_sort OR (s.sort_order = m.first_sort AND s.id >= m.first_id))
        AND COALESCE(s.outcome, '') NOT IN ('cancelled', 'rejected')
      )
      OR (
        m.workflow_id IS NULL
        AND s.system_state = 'closed'
        AND s.outcome = 'success'
      )
    )
)
UPDATE "tasks" t
SET "result_issued_at" = COALESCE(t."completed_at", t."state_changed_at", t."updated_at")
FROM issued_stages ist
WHERE t."stage_id" = ist.id
  AND t."result_issued_at" IS NULL;

-- 3. Системный код и ревизия посева у видов папок (ADR-0021).
ALTER TABLE "node_kinds"
  ADD COLUMN "code" TEXT,
  ADD COLUMN "customized_at" TIMESTAMPTZ,
  ADD COLUMN "catalog_revision" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "node_kinds_code_key" ON "node_kinds" ("code");

-- 4. Системный код, режим append_only и ревизия посева у реестров (ADR-0021, #557).
ALTER TABLE "registries"
  ADD COLUMN "code" TEXT,
  ADD COLUMN "append_only" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "customized_at" TIMESTAMPTZ,
  ADD COLUMN "catalog_revision" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "registries_code_key" ON "registries" ("code");

-- 5. Аннулирование строк реестра без физического удаления и освобождения номеров (#557).
ALTER TABLE "registry_rows"
  ADD COLUMN "annulled_at" TIMESTAMPTZ,
  ADD COLUMN "annulled_by" UUID,
  ADD COLUMN "annul_reason" TEXT;

CREATE INDEX "registry_rows_registry_annulled_idx"
  ON "registry_rows" ("registry_id", "annulled_at");
