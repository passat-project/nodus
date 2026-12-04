-- #634: шаги кнопки живут в одном месте — `rules.steps` у перехода и у
-- действия. Прежний список правил `rules.postFunctions` переименован в
-- `rules.steps`; отдельная колонка шагов действия `workflow_actions.steps`
-- сливается в `rules.steps` и удаляется (два места хранения шагов у одной
-- кнопки запрещены unified-model §7).

UPDATE "workflow_transitions"
SET "rules" = ("rules" - 'postFunctions')
  || jsonb_build_object('steps', COALESCE("rules"->'postFunctions', '[]'::jsonb))
WHERE "rules" ? 'postFunctions';

UPDATE "workflow_actions"
SET "rules" = ("rules" - 'postFunctions')
  || jsonb_build_object(
    'steps',
    COALESCE("rules"->'postFunctions', "rules"->'steps', '[]'::jsonb)
      || COALESCE("steps", '[]'::jsonb)
  );

ALTER TABLE "workflow_actions" DROP COLUMN "steps";
