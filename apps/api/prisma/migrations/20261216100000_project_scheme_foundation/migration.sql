-- Фундамент схемы проекта, дерева папок, ролей и своей копии схемы у проекта (#468, #38, ADR-0065).
-- Дополнительно: уборка замороженной колонки project_types.code_field и возможности schema_row (#38 п.22).

-- 1. Связь скопированной стадии маршрута проекта со стадией типа проекта (ADR-0065 п.9).
ALTER TABLE "workflow_stages"
  ADD COLUMN IF NOT EXISTS "source_stage_id" UUID;

CREATE INDEX IF NOT EXISTS "workflow_stages_source_stage_id_idx"
  ON "workflow_stages"("source_stage_id");

-- 2. Расширение CHECK происхождения задачи на 'scheme' (#38).
ALTER TABLE "record_origins"
  DROP CONSTRAINT IF EXISTS "record_origins_owner_kind_check";

ALTER TABLE "record_origins"
  ADD CONSTRAINT "record_origins_owner_kind_check"
  CHECK ("owner_kind" IN ('button', 'rule', 'scheme'));

-- 3. Тип проекта: дерево папок, роли, схема работ и удаление замороженного code_field.
ALTER TABLE "project_types"
  DROP CONSTRAINT IF EXISTS "project_types_code_field_check";

ALTER TABLE "project_types"
  DROP COLUMN IF EXISTS "code_field";

ALTER TABLE "project_types"
  ADD COLUMN IF NOT EXISTS "folder_tree_json" JSONB,
  ADD COLUMN IF NOT EXISTS "roles_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "scheme_json" JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 4. Проект: собственная копия дерева папок и схемы работ.
ALTER TABLE "projects"
  ADD COLUMN IF NOT EXISTS "folder_tree_json" JSONB,
  ADD COLUMN IF NOT EXISTS "scheme_json" JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 5. Папка структуры: ссылка на узел дерева папок проекта (null для старых/свободных папок).
ALTER TABLE "project_nodes"
  ADD COLUMN IF NOT EXISTS "tree_node_id" TEXT;

CREATE INDEX IF NOT EXISTS "project_nodes_project_id_tree_node_id_idx"
  ON "project_nodes"("project_id", "tree_node_id");

-- 6. Уборка возможности 'schema_row' из node_kinds.config->'capabilities' (#38 п.22).
UPDATE "node_kinds"
SET "config" = jsonb_set(
  "config",
  '{capabilities}',
  COALESCE(
    (
      SELECT jsonb_agg(cap)
      FROM jsonb_array_elements("config"->'capabilities') AS cap
      WHERE cap <> '"schema_row"'::jsonb
    ),
    '[]'::jsonb
  ),
  false
)
WHERE "config" ? 'capabilities'
  AND jsonb_typeof("config"->'capabilities') = 'array'
  AND "config"->'capabilities' @> '["schema_row"]'::jsonb;

-- 7. Бэкфилл: каждый существующий проект получает собственную копию маршрута и схемы типа (ADR-0065 п.9).
DO $$
DECLARE
  v_proj RECORD;
  v_src_wf RECORD;
  v_new_wf_id UUID;
  v_stage RECORD;
  v_trans RECORD;
  v_act RECORD;
  v_stage_map JSONB;
  v_trans_map JSONB;
  v_new_stage_id UUID;
  v_new_trans_id UUID;
  v_mapped_stage UUID;
  v_layout_text TEXT;
  v_rules_text TEXT;
  v_rules_json JSONB;
  v_kv RECORD;
BEGIN
  FOR v_proj IN
    SELECT p."id", p."workflow_id", p."stage_id",
           pt."workflow_id" AS type_workflow_id,
           pt."folder_tree_json" AS type_folder_tree,
           pt."scheme_json" AS type_scheme
    FROM "projects" p
    JOIN "project_types" pt ON pt."id" = p."type_id"
    WHERE p."workflow_id" = pt."workflow_id"
  LOOP
    SELECT * INTO v_src_wf FROM "workflows" WHERE "id" = v_proj."workflow_id";
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    v_new_wf_id := gen_random_uuid();
    v_stage_map := '{}'::jsonb;
    v_trans_map := '{}'::jsonb;

    -- Заранее готовим карту перенумерации стадий и переходов.
    FOR v_stage IN
      SELECT "id" FROM "workflow_stages"
      WHERE "workflow_id" = v_src_wf."id" AND "archived_at" IS NULL
    LOOP
      v_stage_map := jsonb_set(v_stage_map, ARRAY[v_stage."id"::text], to_jsonb(gen_random_uuid()::text));
    END LOOP;

    -- Если текущая стадия проекта архивирована, но реально принадлежит исходному маршруту — включим её в копию.
    IF NOT (v_stage_map ? v_proj."stage_id"::text)
       AND EXISTS (
         SELECT 1 FROM "workflow_stages"
         WHERE "id" = v_proj."stage_id" AND "workflow_id" = v_src_wf."id"
       )
    THEN
      v_stage_map := jsonb_set(v_stage_map, ARRAY[v_proj."stage_id"::text], to_jsonb(gen_random_uuid()::text));
    END IF;

    FOR v_trans IN
      SELECT "id" FROM "workflow_transitions"
      WHERE "workflow_id" = v_src_wf."id" AND "archived_at" IS NULL
    LOOP
      v_trans_map := jsonb_set(v_trans_map, ARRAY[v_trans."id"::text], to_jsonb(gen_random_uuid()::text));
    END LOOP;

    -- Перенумеруем id в layout и rules простым строковым замещением UUID.
    v_layout_text := COALESCE(v_src_wf."layout"::text, '{}');
    v_rules_text := COALESCE(v_src_wf."rules"::text, '[]');

    FOR v_kv IN SELECT key, value #>> '{}' AS val FROM jsonb_each(v_stage_map)
    LOOP
      v_layout_text := replace(v_layout_text, v_kv.key, v_kv.val);
      v_rules_text := replace(v_rules_text, v_kv.key, v_kv.val);
    END LOOP;
    FOR v_kv IN SELECT key, value #>> '{}' AS val FROM jsonb_each(v_trans_map)
    LOOP
      v_layout_text := replace(v_layout_text, v_kv.key, v_kv.val);
      v_rules_text := replace(v_rules_text, v_kv.key, v_kv.val);
    END LOOP;

    -- Перегенерируем id каждого правила копии с сохранением порядка (WITH ORDINALITY),
    -- чтобы не было коллизий с WorkflowRuleRun.
    v_rules_json := v_rules_text::jsonb;
    IF jsonb_typeof(v_rules_json) = 'array' THEN
      SELECT COALESCE(
        jsonb_agg(
          CASE
            WHEN jsonb_typeof(t.elem) = 'object' AND t.elem ? 'id'
            THEN jsonb_set(t.elem, '{id}', to_jsonb(gen_random_uuid()::text))
            ELSE t.elem
          END
          ORDER BY t.ord
        ),
        '[]'::jsonb
      )
      INTO v_rules_json
      FROM jsonb_array_elements(v_rules_json) WITH ORDINALITY AS t(elem, ord);
    END IF;

    -- Нейтральное имя маршрута: не дублируем название (в т.ч. секретного) проекта в таблицу workflows.
    INSERT INTO "workflows" (
      "id", "code", "name", "kind", "owner_id", "is_system", "is_template",
      "version", "published_at", "published_by_id", "customized_at", "catalog_revision",
      "layout", "creation", "rules", "created_at", "updated_at"
    ) VALUES (
      v_new_wf_id, NULL, 'project-instance', 'project', v_proj."id", false, false,
      1, NOW(), NULL, NULL, 0,
      v_layout_text::jsonb, NULL, v_rules_json, NOW(), NOW()
    );

    -- Копируем стадии с сохранением связи source_stage_id.
    FOR v_stage IN
      SELECT * FROM "workflow_stages"
      WHERE "workflow_id" = v_src_wf."id"
        AND ("archived_at" IS NULL OR "id" = v_proj."stage_id")
    LOOP
      v_new_stage_id := (v_stage_map ->> v_stage."id"::text)::uuid;
      INSERT INTO "workflow_stages" (
        "id", "workflow_id", "code", "name", "color", "sort_order",
        "system_state", "outcome", "result_issued", "read_only_fields",
        "source_stage_id", "is_initial", "archived_at", "created_at", "updated_at"
      ) VALUES (
        v_new_stage_id, v_new_wf_id, NULL, v_stage."name", v_stage."color", v_stage."sort_order",
        v_stage."system_state", v_stage."outcome", v_stage."result_issued", v_stage."read_only_fields",
        COALESCE(v_stage."source_stage_id", v_stage."id"), v_stage."is_initial", v_stage."archived_at", NOW(), NOW()
      );
    END LOOP;

    -- Копируем переходы.
    FOR v_trans IN
      SELECT * FROM "workflow_transitions"
      WHERE "workflow_id" = v_src_wf."id" AND "archived_at" IS NULL
    LOOP
      IF NOT (v_stage_map ? v_trans."to_stage_id"::text) THEN
        CONTINUE;
      END IF;
      IF v_trans."from_stage_id" IS NOT NULL AND NOT (v_stage_map ? v_trans."from_stage_id"::text) THEN
        CONTINUE;
      END IF;

      v_new_trans_id := (v_trans_map ->> v_trans."id"::text)::uuid;
      v_rules_text := COALESCE(v_trans."rules"::text, '{}');
      FOR v_kv IN SELECT key, value #>> '{}' AS val FROM jsonb_each(v_stage_map)
      LOOP
        v_rules_text := replace(v_rules_text, v_kv.key, v_kv.val);
      END LOOP;
      FOR v_kv IN SELECT key, value #>> '{}' AS val FROM jsonb_each(v_trans_map)
      LOOP
        v_rules_text := replace(v_rules_text, v_kv.key, v_kv.val);
      END LOOP;

      INSERT INTO "workflow_transitions" (
        "id", "workflow_id", "code", "name", "from_stage_id", "to_stage_id",
        "display", "intent", "archived_at", "sort_order", "rules", "form", "press",
        "created_at", "updated_at"
      ) VALUES (
        v_new_trans_id, v_new_wf_id, NULL, v_trans."name",
        CASE WHEN v_trans."from_stage_id" IS NULL THEN NULL ELSE (v_stage_map ->> v_trans."from_stage_id"::text)::uuid END,
        (v_stage_map ->> v_trans."to_stage_id"::text)::uuid,
        v_trans."display", v_trans."intent", NULL, v_trans."sort_order",
        v_rules_text::jsonb, v_trans."form", v_trans."press",
        NOW(), NOW()
      );
    END LOOP;

    -- Копируем действия без смены статуса.
    FOR v_act IN
      SELECT * FROM "workflow_actions"
      WHERE "workflow_id" = v_src_wf."id" AND "archived_at" IS NULL
    LOOP
      IF v_act."stage_id" IS NOT NULL AND NOT (v_stage_map ? v_act."stage_id"::text) THEN
        CONTINUE;
      END IF;

      v_rules_text := COALESCE(v_act."rules"::text, '{}');
      FOR v_kv IN SELECT key, value #>> '{}' AS val FROM jsonb_each(v_stage_map)
      LOOP
        v_rules_text := replace(v_rules_text, v_kv.key, v_kv.val);
      END LOOP;
      FOR v_kv IN SELECT key, value #>> '{}' AS val FROM jsonb_each(v_trans_map)
      LOOP
        v_rules_text := replace(v_rules_text, v_kv.key, v_kv.val);
      END LOOP;

      INSERT INTO "workflow_actions" (
        "id", "workflow_id", "code", "name", "stage_id", "display", "intent",
        "archived_at", "sort_order", "rules", "form", "created_at", "updated_at"
      ) VALUES (
        gen_random_uuid(), v_new_wf_id, NULL, v_act."name",
        CASE WHEN v_act."stage_id" IS NULL THEN NULL ELSE (v_stage_map ->> v_act."stage_id"::text)::uuid END,
        v_act."display", v_act."intent", NULL, v_act."sort_order",
        v_rules_text::jsonb, v_act."form", NOW(), NOW()
      );
    END LOOP;

    v_mapped_stage := (v_stage_map ->> v_proj."stage_id"::text)::uuid;
    -- Фолбэк на начальную (или первую) стадию новой копии, если исторический stage_id не принадлежал маршруту типа.
    IF v_mapped_stage IS NULL THEN
      SELECT "id" INTO v_mapped_stage
      FROM "workflow_stages"
      WHERE "workflow_id" = v_new_wf_id
      ORDER BY "is_initial" DESC, "sort_order" ASC, "id" ASC
      LIMIT 1;
    END IF;
    IF v_mapped_stage IS NULL THEN
      RAISE EXCEPTION 'Backfill failed: no workflow stages copied for project %', v_proj."id";
    END IF;

    UPDATE "projects"
    SET "workflow_id" = v_new_wf_id,
        "stage_id" = v_mapped_stage,
        "folder_tree_json" = v_proj.type_folder_tree,
        "scheme_json" = v_proj.type_scheme
    WHERE "id" = v_proj."id";
  END LOOP;
END $$;
