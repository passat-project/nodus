-- Нормализация mail_message_id исходящих писем (expand-only): снимаем внешние угловые скобки `<...>`,
-- чтобы формат совпадал с входящим парсером для авто-склейки ответов и дедупликации.
-- Коллизии с уже существующим нормализованным ID и пустые `<>` обрабатываются без нарушения unique-индекса.
WITH candidates AS (
  SELECT
    id,
    NULLIF(btrim(regexp_replace(btrim(mail_message_id), '^<+|>+$', '', 'g')), '') AS normalized,
    ROW_NUMBER() OVER (
      PARTITION BY NULLIF(btrim(regexp_replace(btrim(mail_message_id), '^<+|>+$', '', 'g')), '')
      ORDER BY created_at ASC, id ASC
    ) AS rn
  FROM letters
  WHERE mail_message_id IS NOT NULL
    AND mail_message_id ~ '^\s*<.*>\s*$'
)
UPDATE letters l
SET mail_message_id = c.normalized
FROM candidates c
WHERE l.id = c.id
  AND (
    c.normalized IS NULL
    OR (
      c.rn = 1
      AND NOT EXISTS (
        SELECT 1
        FROM letters existing
        WHERE existing.mail_message_id = c.normalized
          AND existing.id <> c.id
      )
    )
  );
