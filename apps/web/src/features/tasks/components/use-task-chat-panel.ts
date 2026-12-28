import { useChatPanelView } from '../../../shared/chat/chat-panel-toggle.js';

/**
 * Состояние правой колонки карточки задачи («О задаче» + поиск по сообщениям чата, #1964).
 * Лупа открывает `ChatSearchPanel` поверх «О задаче» (кнопка «назад» возвращает к «О задаче»)
 * или standalone (крестик закрывает колонку). Смена задачи или уход со вкладки «Чат»
 * сбрасывает вид поиска, не трогая сохранённое состояние «О задаче».
 */
export function useTaskChatPanel(
  taskId: string,
  conversationId: string | null,
  chatActive: boolean,
  panel: { panelOpen: boolean; setPanelOpen: (open: boolean) => void },
) {
  const view = useChatPanelView({
    open: panel.panelOpen,
    onOpenChange: panel.setPanelOpen,
    resetKey: `${taskId}:${chatActive ? (conversationId ?? '') : ''}`,
  });
  const searchOpen = chatActive && Boolean(conversationId) && view.view === 'search';
  return {
    /** Базовая панель «О задаче» открыта. */
    aboutOpen: view.open,
    /** Открыт режим поиска по сообщениям беседы задачи. */
    searchOpen,
    /** Нужна ли правая колонка в solver (`О задаче` или standalone-поиск). */
    requested: view.open || searchOpen,
    /** Активный вид правой колонки (`files` = «О задаче», `search` = поиск). */
    view: (searchOpen ? 'search' : 'files') as 'files' | 'search',
    openSearch: view.openSearch,
    backFromSearch: view.backFromSearch,
    toggleAbout: view.toggle,
    close: view.close,
  };
}
