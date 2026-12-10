-- Уборка устаревшей возможности `pulse_row` и пустого ключа `capabilities` в `node_kinds.config`
-- (#469, ADR-0065: состав строк списка папок задаётся фильтром вкладки, а не переключателем типа папки).
-- Миграция идемпотентна: удаляет ключ `capabilities` из JSONB-конфига всех видов папок.

UPDATE "node_kinds"
SET "config" = "config" - 'capabilities'
WHERE "config" ? 'capabilities';
