-- Чекпоинты сжатия контекста (#1489): сегменты #943 заменяются эпохами
-- с якорем after_message_id и опциональным дословным хвостом.
ALTER TABLE "assistant_context_segments" RENAME TO "assistant_context_checkpoints";
ALTER TABLE "assistant_context_checkpoints" RENAME COLUMN "to_message_id" TO "after_message_id";
ALTER TABLE "assistant_context_checkpoints" DROP COLUMN "from_message_id";
ALTER TABLE "assistant_context_checkpoints" ADD COLUMN "tail_from_message_id" UUID;
ALTER TABLE "assistant_context_checkpoints" RENAME CONSTRAINT "assistant_context_segments_pkey" TO "assistant_context_checkpoints_pkey";
ALTER TABLE "assistant_context_checkpoints" RENAME CONSTRAINT "assistant_context_segments_session_id_fkey" TO "assistant_context_checkpoints_session_id_fkey";
ALTER INDEX "assistant_context_segments_session_id_seq_key" RENAME TO "assistant_context_checkpoints_session_id_seq_key";
ALTER INDEX "assistant_context_segments_session_id_created_at_idx" RENAME TO "assistant_context_checkpoints_session_id_created_at_idx";
