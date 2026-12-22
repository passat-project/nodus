-- Expand-only: привязка подписки Web Push к сессии пользователя для адресного отзыва (#1710).
ALTER TABLE "push_subscriptions" ADD COLUMN "session_id" UUID;

-- Индекс для адресного удаления подписок конкретной сессии пользователя.
CREATE INDEX "push_subscriptions_user_id_session_id_idx" ON "push_subscriptions"("user_id", "session_id");
