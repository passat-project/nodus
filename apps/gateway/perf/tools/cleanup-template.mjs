/**
 * SQL-шаблон полной зачистки k6-мира (#473 / #1432):
 * удаляет ботов, их команды, дополнительные беседы, сообщения, созданные во время
 * прогона задачи `[k6]%`, файлы, поисковые индексы, события outbox и аудит.
 */
export const K6_CLEANUP_SQL = `-- Вычистка k6-мира (полная стерильность БД после нагрузочного прогона #1432)
BEGIN;

CREATE TEMP TABLE _k6_users(id uuid);
INSERT INTO _k6_users SELECT id FROM users WHERE email LIKE '%@load.nodus.by';

CREATE TEMP TABLE _k6_tasks(id uuid);
INSERT INTO _k6_tasks SELECT id FROM tasks
  WHERE creator_id IN (SELECT id FROM _k6_users)
     OR title LIKE '[k6]%';

CREATE TEMP TABLE _k6_convs(id uuid);
INSERT INTO _k6_convs SELECT id FROM conversations
  WHERE title LIKE 'k6-team-%'
     OR title LIKE 'k6-extra-%'
     OR title = 'k6-common'
     OR created_by IN (SELECT id FROM _k6_users);

CREATE TEMP TABLE _k6_msgs(id uuid);
INSERT INTO _k6_msgs SELECT id FROM messages
  WHERE conversation_id IN (SELECT id FROM _k6_convs)
     OR author_id IN (SELECT id FROM _k6_users);

CREATE TEMP TABLE _k6_files(id uuid);
INSERT INTO _k6_files SELECT id FROM file_objects
  WHERE owner_id IN (SELECT id FROM _k6_users);
INSERT INTO _k6_files SELECT id FROM file_objects
  WHERE derived_from IN (SELECT id FROM _k6_files)
    AND id NOT IN (SELECT id FROM _k6_files);

DELETE FROM search_chunks WHERE
  conversation_id IN (SELECT id FROM _k6_convs)
  OR (source_type = 'message' AND source_id IN (SELECT id FROM _k6_msgs))
  OR (source_type = 'task' AND source_id IN (SELECT id FROM _k6_tasks))
  OR (source_type = 'employee' AND source_id IN (SELECT id FROM _k6_users));

DELETE FROM search_documents WHERE
  conversation_id IN (SELECT id FROM _k6_convs)
  OR author_id IN (SELECT id FROM _k6_users)
  OR (source_type = 'message' AND source_id IN (SELECT id FROM _k6_msgs))
  OR (source_type = 'task' AND source_id IN (SELECT id FROM _k6_tasks))
  OR (source_type = 'employee' AND source_id IN (SELECT id FROM _k6_users));

DELETE FROM search_chat_backfill_state WHERE conversation_id IN (SELECT id FROM _k6_convs);
DELETE FROM search_queries WHERE actor_id IN (SELECT id FROM _k6_users);

DELETE FROM messages WHERE id IN (SELECT id FROM _k6_msgs);
DELETE FROM conversation_members WHERE conversation_id IN (SELECT id FROM _k6_convs) OR user_id IN (SELECT id FROM _k6_users);
DELETE FROM conversations WHERE id IN (SELECT id FROM _k6_convs);

DELETE FROM task_views WHERE user_id IN (SELECT id FROM _k6_users) OR task_id IN (SELECT id FROM _k6_tasks);
DELETE FROM project_views WHERE user_id IN (SELECT id FROM _k6_users);
DELETE FROM tasks WHERE id IN (SELECT id FROM _k6_tasks);

DELETE FROM message_attachments WHERE owner_id IN (SELECT id FROM _k6_users);
DELETE FROM file_objects WHERE id IN (SELECT id FROM _k6_files);

CREATE TEMP TABLE _k6_events(id uuid);
INSERT INTO _k6_events SELECT id FROM events
  WHERE actor_id IN (SELECT id FROM _k6_users)
     OR aggregate_id IN (SELECT id FROM _k6_convs)
     OR aggregate_id IN (SELECT id FROM _k6_msgs)
     OR aggregate_id IN (SELECT id FROM _k6_tasks);
DELETE FROM event_deliveries WHERE event_id IN (SELECT id FROM _k6_events);
DELETE FROM events WHERE id IN (SELECT id FROM _k6_events);

DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM _k6_users);
DELETE FROM notifications WHERE user_id IN (SELECT id FROM _k6_users);
DELETE FROM sessions WHERE user_id IN (SELECT id FROM _k6_users);
DELETE FROM user_tokens WHERE user_id IN (SELECT id FROM _k6_users);
DELETE FROM user_roles WHERE user_id IN (SELECT id FROM _k6_users);
DELETE FROM users WHERE id IN (SELECT id FROM _k6_users);

COMMIT;
`;
