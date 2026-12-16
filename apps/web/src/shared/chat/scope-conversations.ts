/**
 * Карта scope композера → беседа и доступность колокольчика правки (#239, #1624):
 * окну вложений нужен состав участников для автокомплита @упоминаний в подписи
 * и признак, не являются ли текущий хост Заметками (где колокольчик скрыт), но
 * scope треда (`thread:<rootId>`) не содержит conversationId — его знает только
 * смонтированный композер хоста. Композер регистрирует запись на монте; окно
 * читает мапу на открытии.
 */
const scopeConversations = new Map<string, string>();
const scopeEditNotify = new Map<string, boolean>();

export function registerScopeConversation(
  scope: string,
  conversationId?: string,
  editNotifyAllowed = true,
): void {
  if (conversationId) {
    scopeConversations.set(scope, conversationId);
    scopeEditNotify.set(scope, editNotifyAllowed);
  } else {
    scopeConversations.delete(scope);
    scopeEditNotify.delete(scope);
  }
}

export function scopeConversationOf(scope: string): string | undefined {
  return scopeConversations.get(scope);
}

/** Разрешён ли колокольчик «Уведомить прочитавших» в окне правки вложений (#1624). */
export function scopeEditNotifyAllowed(scope: string): boolean {
  return scopeEditNotify.get(scope) ?? true;
}
