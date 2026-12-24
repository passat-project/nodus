-- Индекс для проверки наличия строк реестра у папки при удалении узла и обнулении node_id по project.node_deleted.
CREATE INDEX IF NOT EXISTS "registry_rows_node_idx" ON "registry_rows"("node_id");
