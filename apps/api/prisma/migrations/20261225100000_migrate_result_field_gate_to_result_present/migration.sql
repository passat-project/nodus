-- Data-миграция (#1441): перенос поля 'result' из валидатора `fields_required`
-- в единственный валидатор `result_present` без дублей.
-- Идемпотентна: повторный запуск не затрагивает ни одной строки.

CREATE OR REPLACE FUNCTION pg_temp.migrate_result_field_validator(rules_json jsonb)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  validators jsonb;
  v jsonb;
  filtered_fields jsonb;
  new_validators jsonb := '[]'::jsonb;
  has_result_field boolean := false;
  has_result_present boolean := false;
BEGIN
  IF rules_json IS NULL OR jsonb_typeof(rules_json) <> 'object' THEN
    RETURN rules_json;
  END IF;

  validators := rules_json->'validators';
  IF validators IS NULL OR jsonb_typeof(validators) <> 'array' THEN
    RETURN rules_json;
  END IF;

  FOR v IN SELECT elem FROM jsonb_array_elements(validators) AS t(elem) LOOP
    IF v->>'kind' = 'result_present' THEN
      has_result_present := true;
      new_validators := new_validators || jsonb_build_array(v);
    ELSIF v->>'kind' = 'fields_required'
      AND jsonb_typeof(v->'fields') = 'array'
      AND (v->'fields') ? 'result' THEN
      has_result_field := true;
      SELECT COALESCE(jsonb_agg(f), '[]'::jsonb)
      INTO filtered_fields
      FROM jsonb_array_elements(v->'fields') AS tf(f)
      WHERE f <> '"result"'::jsonb;

      IF jsonb_array_length(filtered_fields) > 0 THEN
        new_validators := new_validators || jsonb_build_array(jsonb_set(v, '{fields}', filtered_fields));
      END IF;
    ELSE
      new_validators := new_validators || jsonb_build_array(v);
    END IF;
  END LOOP;

  IF NOT has_result_field THEN
    RETURN rules_json;
  END IF;

  IF NOT has_result_present THEN
    new_validators := new_validators || jsonb_build_array(jsonb_build_object('kind', 'result_present'));
  END IF;

  RETURN jsonb_set(rules_json, '{validators}', new_validators);
END;
$$;

UPDATE "workflow_transitions"
SET "rules" = pg_temp.migrate_result_field_validator("rules")
WHERE "rules" IS NOT NULL
  AND jsonb_typeof("rules"->'validators') = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements("rules"->'validators') AS v(elem)
    WHERE v.elem->>'kind' = 'fields_required'
      AND jsonb_typeof(v.elem->'fields') = 'array'
      AND (v.elem->'fields') ? 'result'
  );

UPDATE "workflow_actions"
SET "rules" = pg_temp.migrate_result_field_validator("rules")
WHERE "rules" IS NOT NULL
  AND jsonb_typeof("rules"->'validators') = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements("rules"->'validators') AS v(elem)
    WHERE v.elem->>'kind' = 'fields_required'
      AND jsonb_typeof(v.elem->'fields') = 'array'
      AND (v.elem->'fields') ? 'result'
  );
