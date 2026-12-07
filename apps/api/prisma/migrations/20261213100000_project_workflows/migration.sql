-- Б9 «Маршрут проекта» (#856): третья категория движка «Процессы» (`kind = 'project'`).
-- Expand-миграция: добавляем `workflow_id` и метаданные «засева один раз» на `project_types`,
-- добавляем `(workflow_id, stage_id, system_state, state_changed_at)` на `projects`, снимаем
-- старый CHECK `projects_status_completed_at_check` (архив теперь ортогонален статусу маршрута
-- и сохраняет `completed_at`), атомарно сеем маршруты «Договор», «Тема» и простых маршрутов для
-- пользовательских типов, и переносим все существующие проекты без потерь данных.

-- 1. Expand-колонки типов проектов (`project_types`).
ALTER TABLE "project_types"
  ADD COLUMN "code" TEXT,
  ADD COLUMN "workflow_id" UUID,
  ADD COLUMN "customized_at" TIMESTAMPTZ,
  ADD COLUMN "catalog_revision" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "project_types_code_key" ON "project_types"("code");
CREATE INDEX "project_types_workflow_id_idx" ON "project_types"("workflow_id");

-- Проставляем системные коды посевным типам «Договор» и «Тема».
UPDATE "project_types"
SET "code" = 'contract', "catalog_revision" = 1
WHERE "id" = '11111111-1111-4111-8111-111111111111' AND "code" IS NULL;

UPDATE "project_types"
SET "code" = 'topic', "catalog_revision" = 1
WHERE "id" = '22222222-2222-4222-8222-222222222222' AND "code" IS NULL;

-- 2. Expand-колонки проектов (`projects`).
-- Снимаем старый CHECK, который запрещал хранить `completed_at` у архивного проекта:
-- архив теперь ортогонален итоговому статусу маршрута (`archived_at` ≠ NULL при `completed_at` ≠ NULL).
ALTER TABLE "projects"
  DROP CONSTRAINT IF EXISTS "projects_status_completed_at_check";

ALTER TABLE "projects"
  ADD COLUMN "workflow_id" UUID,
  ADD COLUMN "stage_id" UUID,
  ADD COLUMN "system_state" TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN "state_changed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "projects"
  ADD CONSTRAINT "projects_system_state_check"
    CHECK ("system_state" IN ('backlog', 'active', 'paused', 'done', 'closed'));

CREATE INDEX "projects_stage_id_idx" ON "projects"("stage_id");
CREATE INDEX "projects_type_id_stage_id_idx" ON "projects"("type_id", "stage_id");
CREATE INDEX "projects_archived_at_updated_at_id_idx" ON "projects"("archived_at", "updated_at" DESC, "id");

-- 3. Атомарный посев системных маршрутов «Договор» (`project.contract`) и «Тема» (`project.topic`).
-- Детерминированные UUID согласованы с `project-catalog.ts` (один источник правды).
INSERT INTO "workflows" (
  "id", "code", "name", "kind", "is_system", "is_template",
  "version", "published_at", "catalog_revision", "layout", "rules",
  "created_at", "updated_at"
) VALUES
  (
    '51000000-0000-4000-8000-000000000001',
    'project.contract',
    'Договор',
    'project',
    true,
    false,
    1,
    CURRENT_TIMESTAMP,
    1,
    '{}'::jsonb,
    '[]'::jsonb,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  ),
  (
    '52000000-0000-4000-8000-000000000001',
    'project.topic',
    'Тема',
    'project',
    true,
    false,
    1,
    CURRENT_TIMESTAMP,
    1,
    '{}'::jsonb,
    '[]'::jsonb,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  )
ON CONFLICT ("code") DO NOTHING;

-- Стадии маршрута «Договор»: Подготовка → Проектирование → Экспертиза → Сдан заказчику → Завершён.
INSERT INTO "workflow_stages" (
  "id", "workflow_id", "code", "name", "color", "sort_order",
  "system_state", "outcome", "result_issued", "is_initial",
  "created_at", "updated_at"
) VALUES
  ('51000000-0000-4000-8100-000000000001', '51000000-0000-4000-8000-000000000001', 'preparation', 'Подготовка',     'neutral', 0, 'backlog', NULL,      false, true,  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('51000000-0000-4000-8100-000000000002', '51000000-0000-4000-8000-000000000001', 'design',      'Проектирование', 'info',    1, 'active',  NULL,      false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('51000000-0000-4000-8100-000000000003', '51000000-0000-4000-8000-000000000001', 'expertise',   'Экспертиза',     'warning', 2, 'active',  NULL,      false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('51000000-0000-4000-8100-000000000004', '51000000-0000-4000-8000-000000000001', 'delivered',   'Сдан заказчику', 'success', 3, 'active',  NULL,      false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('51000000-0000-4000-8100-000000000005', '51000000-0000-4000-8000-000000000001', 'completed',   'Завершён',       'success', 4, 'closed',  'success', false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  -- Стадии маршрута «Тема»: Действует → Завершена.
  ('52000000-0000-4000-8100-000000000001', '52000000-0000-4000-8000-000000000001', 'active',      'Действует',      'info',    0, 'active',  NULL,      false, true,  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('52000000-0000-4000-8100-000000000002', '52000000-0000-4000-8000-000000000001', 'completed',   'Завершена',      'success', 1, 'closed',  'success', false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("workflow_id", "code") DO NOTHING;

-- Переходы маршрута «Договор» и «Тема» (жмут руководитель и помощники проекта).
INSERT INTO "workflow_transitions" (
  "id", "workflow_id", "code", "name", "from_stage_id", "to_stage_id",
  "display", "intent", "sort_order", "rules", "form",
  "created_at", "updated_at"
) VALUES
  -- Договор
  ('51000000-0000-4000-8200-000000000001', '51000000-0000-4000-8000-000000000001', 'start_design',            'В проектирование',        '51000000-0000-4000-8100-000000000001', '51000000-0000-4000-8100-000000000002', 'primary', 'action',  0, '{"conditions":[{"kind":"role_in","roles":["manager","assistant"]}],"validators":[],"steps":[]}'::jsonb, '{"enabled":false,"sections":[]}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('51000000-0000-4000-8200-000000000002', '51000000-0000-4000-8000-000000000001', 'to_expertise',            'На экспертизу',           '51000000-0000-4000-8100-000000000002', '51000000-0000-4000-8100-000000000003', 'primary', 'action',  0, '{"conditions":[{"kind":"role_in","roles":["manager","assistant"]}],"validators":[],"steps":[]}'::jsonb, '{"enabled":false,"sections":[]}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('51000000-0000-4000-8200-000000000003', '51000000-0000-4000-8000-000000000001', 'deliver_direct',          'Сдать заказчику',         '51000000-0000-4000-8100-000000000002', '51000000-0000-4000-8100-000000000004', 'button',  'action',  1, '{"conditions":[{"kind":"role_in","roles":["manager","assistant"]}],"validators":[],"steps":[]}'::jsonb, '{"enabled":false,"sections":[]}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('51000000-0000-4000-8200-000000000004', '51000000-0000-4000-8000-000000000001', 'deliver_after_expertise', 'Сдать заказчику',         '51000000-0000-4000-8100-000000000003', '51000000-0000-4000-8100-000000000004', 'primary', 'action',  0, '{"conditions":[{"kind":"role_in","roles":["manager","assistant"]}],"validators":[],"steps":[]}'::jsonb, '{"enabled":false,"sections":[]}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('51000000-0000-4000-8200-000000000005', '51000000-0000-4000-8000-000000000001', 'return_to_design',        'Вернуть в проектирование','51000000-0000-4000-8100-000000000003', '51000000-0000-4000-8100-000000000002', 'button',  'service', 1, '{"conditions":[{"kind":"role_in","roles":["manager","assistant"]}],"validators":[],"steps":[]}'::jsonb, '{"enabled":false,"sections":[]}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('51000000-0000-4000-8200-000000000006', '51000000-0000-4000-8000-000000000001', 'complete',                'Завершить',               '51000000-0000-4000-8100-000000000004', '51000000-0000-4000-8100-000000000005', 'primary', 'action',  0, '{"conditions":[{"kind":"role_in","roles":["manager","assistant"]}],"validators":[],"steps":[]}'::jsonb, '{"enabled":false,"sections":[]}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('51000000-0000-4000-8200-000000000007', '51000000-0000-4000-8000-000000000001', 'reopen',                  'Вернуть в работу',        '51000000-0000-4000-8100-000000000005', '51000000-0000-4000-8100-000000000002', 'button',  'service', 0, '{"conditions":[{"kind":"role_in","roles":["manager","assistant"]}],"validators":[],"steps":[]}'::jsonb, '{"enabled":false,"sections":[]}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  -- Тема
  ('52000000-0000-4000-8200-000000000001', '52000000-0000-4000-8000-000000000001', 'complete',                'Завершить',               '52000000-0000-4000-8100-000000000001', '52000000-0000-4000-8100-000000000002', 'primary', 'action',  0, '{"conditions":[{"kind":"role_in","roles":["manager","assistant"]}],"validators":[],"steps":[]}'::jsonb, '{"enabled":false,"sections":[]}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('52000000-0000-4000-8200-000000000002', '52000000-0000-4000-8000-000000000001', 'reopen',                  'Вернуть в работу',        '52000000-0000-4000-8100-000000000002', '52000000-0000-4000-8100-000000000001', 'button',  'service', 0, '{"conditions":[{"kind":"role_in","roles":["manager","assistant"]}],"validators":[],"steps":[]}'::jsonb, '{"enabled":false,"sections":[]}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("workflow_id", "code") DO NOTHING;

-- Привязываем «Договор» и «Тему» к их маршрутам.
UPDATE "project_types"
SET "workflow_id" = '51000000-0000-4000-8000-000000000001'
WHERE "id" = '11111111-1111-4111-8111-111111111111' AND "workflow_id" IS NULL;

UPDATE "project_types"
SET "workflow_id" = '52000000-0000-4000-8000-000000000001'
WHERE "id" = '22222222-2222-4222-8222-222222222222' AND "workflow_id" IS NULL;

-- 4. Для всех пользовательских типов проектов, уже существующих в БД без маршрута,
-- создаём простой маршрут «Действует → Завершён» с кнопками «Завершить» и «Вернуть в работу».
DO $$
DECLARE
  pt RECORD;
  wf_id UUID;
  st_active UUID;
  st_closed UUID;
BEGIN
  FOR pt IN SELECT "id", "name" FROM "project_types" WHERE "workflow_id" IS NULL LOOP
    wf_id := gen_random_uuid();
    st_active := gen_random_uuid();
    st_closed := gen_random_uuid();

    INSERT INTO "workflows" (
      "id", "code", "name", "kind", "is_system", "is_template",
      "version", "published_at", "catalog_revision", "layout", "rules",
      "created_at", "updated_at"
    ) VALUES (
      wf_id, NULL, pt."name", 'project', false, false,
      1, CURRENT_TIMESTAMP, 0, '{}'::jsonb, '[]'::jsonb,
      CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    );

    INSERT INTO "workflow_stages" (
      "id", "workflow_id", "code", "name", "color", "sort_order",
      "system_state", "outcome", "result_issued", "is_initial",
      "created_at", "updated_at"
    ) VALUES
      (st_active, wf_id, NULL, 'Действует', 'info',    0, 'active', NULL,      false, true,  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
      (st_closed, wf_id, NULL, 'Завершён',  'success', 1, 'closed', 'success', false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

    INSERT INTO "workflow_transitions" (
      "id", "workflow_id", "code", "name", "from_stage_id", "to_stage_id",
      "display", "intent", "sort_order", "rules", "form",
      "created_at", "updated_at"
    ) VALUES
      (gen_random_uuid(), wf_id, NULL, 'Завершить',        st_active, st_closed, 'primary', 'action',  0, '{"conditions":[{"kind":"role_in","roles":["manager","assistant"]}],"validators":[],"steps":[]}'::jsonb, '{"enabled":false,"sections":[]}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
      (gen_random_uuid(), wf_id, NULL, 'Вернуть в работу', st_closed, st_active, 'button',  'service', 0, '{"conditions":[{"kind":"role_in","roles":["manager","assistant"]}],"validators":[],"steps":[]}'::jsonb, '{"enabled":false,"sections":[]}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

    UPDATE "project_types" SET "workflow_id" = wf_id WHERE "id" = pt."id";
  END LOOP;
END $$;

-- 5. Бэкфилл всех существующих проектов без потерь:
-- - active    → начальная стадия маршрута своего типа, archived_at = NULL;
-- - completed → итоговая (closed/success) стадия маршрута своего типа, archived_at = NULL;
-- - archived  → итоговая (closed/success) стадия маршрута своего типа + сохранённый archived_at.
UPDATE "projects" p
SET
  "workflow_id" = pt."workflow_id",
  "stage_id" = CASE
    WHEN p."status" = 'active' THEN (
      SELECT s."id" FROM "workflow_stages" s
      WHERE s."workflow_id" = pt."workflow_id" AND s."archived_at" IS NULL AND s."is_initial" = true
      ORDER BY s."sort_order" ASC LIMIT 1
    )
    ELSE (
      SELECT s."id" FROM "workflow_stages" s
      WHERE s."workflow_id" = pt."workflow_id" AND s."archived_at" IS NULL
        AND s."system_state" = 'closed' AND s."outcome" = 'success'
      ORDER BY s."sort_order" ASC LIMIT 1
    )
  END,
  "system_state" = CASE
    WHEN p."status" = 'active' THEN COALESCE(
      (
        SELECT s."system_state" FROM "workflow_stages" s
        WHERE s."workflow_id" = pt."workflow_id" AND s."archived_at" IS NULL AND s."is_initial" = true
        ORDER BY s."sort_order" ASC LIMIT 1
      ),
      'active'
    )
    ELSE 'closed'
  END,
  "completed_at" = CASE
    WHEN p."status" = 'active' THEN NULL
    ELSE COALESCE(p."completed_at", p."archived_at", p."updated_at")
  END,
  "archived_at" = CASE
    WHEN p."status" = 'archived' THEN COALESCE(p."archived_at", p."updated_at")
    ELSE NULL
  END,
  "state_changed_at" = COALESCE(p."archived_at", p."completed_at", p."updated_at", p."created_at")
FROM "project_types" pt
WHERE p."type_id" = pt."id" AND (p."workflow_id" IS NULL OR p."stage_id" IS NULL);

-- 6. Жёсткая SQL-верификация полноты миграции до фиксации NOT NULL.
DO $$
DECLARE
  missing_types INT;
  missing_projects INT;
BEGIN
  SELECT COUNT(*) INTO missing_types FROM "project_types" WHERE "workflow_id" IS NULL;
  IF missing_types > 0 THEN
    RAISE EXCEPTION 'Migration 20261213100000_project_workflows failed: % project_types without workflow_id', missing_types;
  END IF;

  SELECT COUNT(*) INTO missing_projects FROM "projects" WHERE "workflow_id" IS NULL OR "stage_id" IS NULL;
  IF missing_projects > 0 THEN
    RAISE EXCEPTION 'Migration 20261213100000_project_workflows failed: % projects without workflow_id or stage_id', missing_projects;
  END IF;
END $$;

-- 7. Фиксируем NOT NULL после подтверждения целостности данных.
ALTER TABLE "project_types" ALTER COLUMN "workflow_id" SET NOT NULL;
ALTER TABLE "projects" ALTER COLUMN "workflow_id" SET NOT NULL;
ALTER TABLE "projects" ALTER COLUMN "stage_id" SET NOT NULL;
