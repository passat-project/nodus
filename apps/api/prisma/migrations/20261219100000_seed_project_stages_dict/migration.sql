-- Посев справочника «Стадии проектирования» (`project-stage`) и атрибута папки «Стадия проектирования»
-- для типа папки «Стадия» и дерева папок типа проекта «Договор» (#468, #638, ADR-0065):
-- 1) справочник `project-stage` (Предпроектная (ПД), Архитектурная (А), Строительная (С));
-- 2) портальный атрибут `Стадия проектирования` (`enum`, справочник `project-stage`);
-- 3) привязка атрибута к виду папки «Стадия» (`33333333-3333-4333-8333-333333333301`).
-- Expand-only + полностью идемпотентно (`ON CONFLICT DO NOTHING`).

INSERT INTO "dictionaries" ("id", "code", "name", "hierarchical", "is_system", "created_at", "updated_at")
VALUES (
  '63800000-0000-4000-8400-000000000003',
  'project-stage',
  'Стадии проектирования',
  false,
  false,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "dictionary_items" ("id", "dictionary_id", "code", "name", "color", "sort_order", "created_at", "updated_at")
SELECT v."id", d."id", v."code", v."name", NULL::text, v."sort_order", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "dictionaries" d
CROSS JOIN (VALUES
  ('63800000-0000-4000-8403-000000000001'::uuid, 'ПД', 'Предпроектная (ПД)', 10),
  ('63800000-0000-4000-8403-000000000002'::uuid, 'А',  'Архитектурная (А)',  20),
  ('63800000-0000-4000-8403-000000000003'::uuid, 'С',  'Строительная (С)',   30)
) AS v("id", "code", "name", "sort_order")
WHERE d."code" = 'project-stage'
ON CONFLICT ("dictionary_id", "code") DO NOTHING;

DO $$
DECLARE
  dict_stage_id UUID;
  field_stage_id UUID := '63800000-0000-4000-8000-000000000030'::uuid;
  stage_kind_id UUID := '33333333-3333-4333-8333-333333333301'::uuid;
  free_name TEXT := 'Стадия проектирования';
  suffix INT := 1;
BEGIN
  SELECT "id" INTO dict_stage_id FROM "dictionaries" WHERE "code" = 'project-stage' LIMIT 1;
  IF dict_stage_id IS NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM "field_definitions" WHERE "id" = field_stage_id) THEN
    WHILE EXISTS (SELECT 1 FROM "field_definitions" WHERE lower(btrim("name")) = lower(free_name)) LOOP
      suffix := suffix + 1;
      free_name := 'Стадия проектирования ' || suffix::text;
    END LOOP;
    INSERT INTO "field_definitions" (
      "id", "number", "type", "name", "hint", "settings", "default_value",
      "report_indexed", "is_company", "employee_card", "sort_order",
      "created_by_id", "number_series_id", "created_at", "updated_at"
    ) VALUES (
      field_stage_id,
      nextval('field_definitions_number_seq'),
      'enum',
      free_name,
      NULL,
      jsonb_build_object('dictionaryId', dict_stage_id::text),
      NULL,
      false,
      false,
      false,
      306,
      NULL,
      NULL,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    )
    ON CONFLICT ("id") DO NOTHING;
  END IF;

  IF EXISTS (SELECT 1 FROM "node_kinds" WHERE "id" = stage_kind_id) THEN
    INSERT INTO "field_bindings" ("id", "definition_id", "target_kind", "target_id", "default_formula", "number_on_create", "created_at")
    VALUES (gen_random_uuid(), field_stage_id, 'node_kind', stage_kind_id, NULL, false, CURRENT_TIMESTAMP)
    ON CONFLICT ("definition_id", "target_kind", "target_id") DO NOTHING;
  END IF;
END $$;
