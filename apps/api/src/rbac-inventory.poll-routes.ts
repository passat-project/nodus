/**
 * Опросы (#1121): общая причина «членство в беседе» и маршруты без
 * отдельного права. Тонкие права (автор/owner/admin для закрытия и выгрузки,
 * голос — членство) проверяет сервис чата; вынесено из общего реестра, чтобы
 * rbac-inventory.reasons.ts не разрастался (I5).
 */
export const CHAT_MEMBERSHIP = 'членство и роль в беседе — матрица прав в сервисе чата';

const PROJECT_SPACE_MEMBERSHIP =
  'участие в проекте (roster + canView) и видимость неконфиденциальных веток в сервисе чата (#456)';

export const CHAT_POLL_ROUTE_REASONS: Record<string, string> = {
  'POST /chat/conversations/:id/messages/:messageId/poll/vote': CHAT_MEMBERSHIP,
  'DELETE /chat/conversations/:id/messages/:messageId/poll/vote': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/messages/:messageId/poll/options': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/messages/:messageId/poll/close': CHAT_MEMBERSHIP,
  'PATCH /chat/conversations/:id/messages/:messageId/poll': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/messages/:messageId/poll/voters': CHAT_MEMBERSHIP,
  'GET /chat/conversations/:id/messages/:messageId/poll/export.xlsx': CHAT_MEMBERSHIP,
  // Пространство проекта в мессенджере (#456): доступ по членству/участию в сервисе.
  'GET /chat/conversations/:id': PROJECT_SPACE_MEMBERSHIP,
  'POST /chat/conversations/:id/follow': CHAT_MEMBERSHIP,
  'POST /chat/conversations/:id/join': PROJECT_SPACE_MEMBERSHIP,
  'GET /chat/conversations/by-project/:projectId/chat': PROJECT_SPACE_MEMBERSHIP,
  'GET /chat/conversations/by-project/:projectId/nodes/:nodeId': PROJECT_SPACE_MEMBERSHIP,
  'POST /chat/conversations/by-project/:projectId/nodes/:nodeId/messages': PROJECT_SPACE_MEMBERSHIP,
  'GET /chat/projects': PROJECT_SPACE_MEMBERSHIP,
  'PATCH /chat/projects/:projectId': PROJECT_SPACE_MEMBERSHIP,
  'GET /chat/projects/:projectId/space-summary': PROJECT_SPACE_MEMBERSHIP,
  'GET /chat/projects/:projectId/conversations': PROJECT_SPACE_MEMBERSHIP,
  'GET /chat/projects/:projectId/feed': PROJECT_SPACE_MEMBERSHIP,
  'GET /chat/projects/:projectId/nodes-summary': PROJECT_SPACE_MEMBERSHIP,
  'GET /chat/projects/:projectId/attachments': PROJECT_SPACE_MEMBERSHIP,
  'GET /chat/projects/:projectId/attachments/counts': PROJECT_SPACE_MEMBERSHIP,
};
