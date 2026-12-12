-- Одноразовый идемпотентный перевод перенесённых системных логов Bitrix24
-- («Система Nodus», `client_message_id LIKE 'b24:%'`) в вид `kind = 'system'`
-- (исторический режим `legacy`, `payload = NULL`) + пересчёт `tasks.comments_count` (#733).
--
-- Dry-run: замените `COMMIT;` на `ROLLBACK;` в конце скрипта для проверки числа строк.
-- Проверено аудитом на `nodus_night` (12.12.2026):
--   task: 45 795 / 45 860 (99.86%), project_chat: 2 724 / 2 780 (98.0%), group: 327 / 383.
-- Живые реплики неразрешённых авторов (`direct` и несистемный текст) не затрагиваются.

BEGIN;

WITH sys_admin AS (
  SELECT id FROM users WHERE email = 'admin@nodus.local' LIMIT 1
),
updated AS (
  UPDATE messages m
  SET kind = 'system',
      payload = NULL,
      updated_at = now()
  FROM conversations c, sys_admin sa
  WHERE m.conversation_id = c.id
    AND m.author_id = sa.id
    AND m.client_message_id LIKE 'b24:%'
    AND m.kind = 'text'
    AND m.deleted_at IS NULL
    AND NOT m.obliterated
    AND c.type IN ('task', 'project_chat', 'group')
    AND (
      m.text ~ '^(Задача |Необходимо указать|Крайний срок|Ответственный|Постановщик|Соисполнитель|Наблюдатель|Напоминание|Внимание!|Чат создан|Пользователь |Создан новый проект|Групповой чат\. Общайтесь)'
      OR m.text ~ '(, задача просрочена|, задача почти просрочена|задача просрочена|задача почти просрочена)'
      OR m.text ~ '(создал(\(а\)|[аиa])? |изменил(\(а\)|[аиa])? |сменил(\(а\)|[аиa])? |установил(\(а\)|[аиa])? |выполнил(\(а\)|[аиa])? |завершил(\(а\)|[аиa])? |возобновил(\(а\)|[аиa])? |приостановил(\(а\)|[аиa])? |продолжил(\(а\)|[аиa])? |отложил(\(а\)|[аиa])? |принял(\(а\)|[аиa])? |вернул(\(а\)|[аиa])? |начал(\(а\)|[аиa])? выполнять|отметил(\(а\)|[аиa])? |снял(\(а\)|[аиa])? |добавил(\(а\)|[аиa])? |удалил(\(а\)|[аиa])? |исключил(\(а\)|[аиa])? |вступил(\(а\)|[аиa])? |покинул(\(а\)|[аиa])? |вышел|вышла|переименовал(\(а\)|[аиa])? |назначил(\(а\)|[аиa])? |стал(\(а\)|[аиa])? |перестал(\(а\)|[аиa])? |пригласил(\(а\)|[аиa])? |закрепил(\(а\)|[аиa])? |открепил(\(а\)|[аиa])? |указал(\(а\)|[аиa])? |поменял(\(а\)|[аиa])? |обновил(\(а\)|[аиa])? |убрал(\(а\)|[аиa])? |перенёс|перенесл)'
    )
  RETURNING m.id
)
SELECT count(*) AS migrated_system_messages FROM updated;

-- Пересчёт `tasks.comments_count` только по живым пользовательским сообщениям `kind IN ('text', 'poll')`:
UPDATE tasks t
SET comments_count = COALESCE((
  SELECT count(*)::int
  FROM conversations c
  JOIN messages m ON m.conversation_id = c.id
  WHERE c.type = 'task'
    AND c.task_id = t.id
    AND m.kind IN ('text', 'poll')
    AND m.deleted_at IS NULL
    AND NOT m.obliterated
), 0)
WHERE t.comments_count IS DISTINCT FROM COALESCE((
  SELECT count(*)::int
  FROM conversations c
  JOIN messages m ON m.conversation_id = c.id
  WHERE c.type = 'task'
    AND c.task_id = t.id
    AND m.kind IN ('text', 'poll')
    AND m.deleted_at IS NULL
    AND NOT m.obliterated
), 0);

COMMIT;
