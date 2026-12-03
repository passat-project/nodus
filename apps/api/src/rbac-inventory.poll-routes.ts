/**
 * Опросы (#1121): общая причина «членство в беседе» и маршруты без
 * отдельного права. Тонкие права (автор/owner/admin для закрытия и выгрузки,
 * голос — членство) проверяет сервис чата; вынесено из общего реестра, чтобы
 * rbac-inventory.reasons.ts не разрастался (I5).
 */
export const CHAT_MEMBERSHIP = 'членство и роль в беседе — матрица прав в сервисе чата';

export const CHAT_POLL_ROUTE_REASONS: Record<string, string> = {
  'POST /chat/conversations/:id/messages/:messageId/poll/vote': CHAT_MEMBERSHIP,
  'DELETE /chat/conversations/:id/messages/:messageId/poll/vote': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/messages/:messageId/poll/options': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/messages/:messageId/poll/close': CHAT_MEMBERSHIP,
  'PATCH /chat/conversations/:id/messages/:messageId/poll': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/messages/:messageId/poll/voters': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/messages/:messageId/poll/export.xlsx': CHAT_MEMBERSHIP,
};
