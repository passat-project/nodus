-- PR 4C (#1709): запрет противоречивой комбинации режимов доступа в kb_spaces
-- (при ограниченном чтении редактирование не может быть открыто для всех сотрудников).
UPDATE "kb_spaces"
SET "edit_mode" = 'restricted'
WHERE "read_mode" = 'restricted' AND "edit_mode" = 'all';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'kb_spaces_restricted_read_no_edit_all_chk'
      AND conrelid = '"kb_spaces"'::regclass
  ) THEN
    ALTER TABLE "kb_spaces"
      ADD CONSTRAINT "kb_spaces_restricted_read_no_edit_all_chk"
      CHECK (NOT ("read_mode" = 'restricted' AND "edit_mode" = 'all'));
  END IF;
END $$;
