-- Expand-only: индекс по counterparty_id в letter_attached_refs для быстрой проверки ссылок при удалении контрагента (#1710).
CREATE INDEX "letter_attached_refs_counterparty_id_idx" ON "letter_attached_refs"("counterparty_id");
