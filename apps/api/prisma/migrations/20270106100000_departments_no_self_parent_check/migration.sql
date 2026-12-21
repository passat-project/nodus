-- W9-02: запрет самоцикла (parent_id = id) на уровне БД без длительной блокировки таблицы.
ALTER TABLE "departments"
  ADD CONSTRAINT "departments_parent_not_self_check"
  CHECK ("parent_id" IS DISTINCT FROM "id") NOT VALID;

ALTER TABLE "departments"
  VALIDATE CONSTRAINT "departments_parent_not_self_check";
