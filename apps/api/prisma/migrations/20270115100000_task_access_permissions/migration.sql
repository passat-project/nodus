-- Новые гранулярные права доступа к задачам (#1961):
-- 1) Системной роли «Администратор» (`admin`) выдаются все новые права.
-- 2) Роли «Руководитель» (`head`) выдаются просмотр задач своего отдела и
--    базовые рабочие права (делегирование, участники, чек-лист, правка/удаление
--    своих задач, экспорт); правка основных полей исполнителем выключена.
-- 3) Роли «Сотрудник» (`employee`) и всем прочим ролям, уже имеющим `task.create`,
--    выдаются базовые рабочие права, чтобы обновление не ломало делегирование,
--    участников, чек-лист, удаление своих задач и экспорт.

INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p."permission"
FROM "roles" r
CROSS JOIN (
  VALUES
    ('task.view_department'),
    ('task.edit_department'),
    ('task.delete_department'),
    ('task.assignee_edit'),
    ('task.assignee_participants'),
    ('task.assignee_checklist'),
    ('task.creator_edit_closed'),
    ('task.creator_delete'),
    ('task.export')
) AS p("permission")
WHERE r."code" = 'admin'
ON CONFLICT ("role_id", "permission") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p."permission"
FROM "roles" r
CROSS JOIN (
  VALUES
    ('task.view_department'),
    ('task.assign'),
    ('task.assignee_participants'),
    ('task.assignee_checklist'),
    ('task.creator_edit_closed'),
    ('task.creator_delete'),
    ('task.export')
) AS p("permission")
WHERE r."code" = 'head'
ON CONFLICT ("role_id", "permission") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission")
SELECT DISTINCT r."id", p."permission"
FROM "roles" r
CROSS JOIN (
  VALUES
    ('task.assign'),
    ('task.assignee_participants'),
    ('task.assignee_checklist'),
    ('task.creator_edit_closed'),
    ('task.creator_delete'),
    ('task.export')
) AS p("permission")
WHERE r."code" = 'employee'
   OR (
     r."code" NOT IN ('admin', 'head')
     AND EXISTS (
       SELECT 1 FROM "role_permissions" rp
       WHERE rp."role_id" = r."id" AND rp."permission" = 'task.create'
     )
   )
ON CONFLICT ("role_id", "permission") DO NOTHING;
