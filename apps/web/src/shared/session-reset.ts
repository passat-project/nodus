import { queryClient } from './lib/query-client.js';
import { nextSessionEpoch } from './lib/session-epoch.js';
import { clearSavedListFilters } from './views/list-filters-storage.js';

/**
 * Единственная точка сброса сессии (AUD-005): любой переход
 * «пользователь → аноним» (выход, мёртвая сессия) и «A → B» (refresh вернул
 * токен чужого аккаунта) обязан стереть данные предыдущего пользователя из
 * памяти вкладки — иначе следующий вошедший видит чужой кэш запросов.
 *
 * Персистентные сторы с личными данными (черновики чата) подписываются
 * через `registerSessionReset` — так сброс остаётся одной функцией, а
 * shared/session-reset не тянет их модули (цикл с auth-store).
 */
type SessionResetHandler = (previousUserId: string | null) => void;

const handlers = new Set<SessionResetHandler>();

/** Регистрирует обработчик сброса сессии и возвращает функцию отписки (W16-23). */
export function registerSessionReset(handler: SessionResetHandler): () => void {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

/** previousUserId — кем была сессия до сброса: ключи личных данных этого
 *  пользователя удаляются из localStorage (черновики остаются — их вернёт
 *  повторный вход, см. chat-drafts). */
export function resetSessionState(previousUserId: string | null = null): void {
  // Новая эпоха — ДО чистки: мутации прежней сессии, ещё в полёте, по ответе
  // не пишут в чистый кэш (колбэки привязаны к эпохе старта).
  nextSessionEpoch();
  // Удаляем запросы целиком, как `queryClient.clear()`, но активные публичные
  // запросы (страницы сброса/приглашения, возможности входа) не трогаем: они не
  // содержат данных пользователя, а их уничтожение навсегда вешает смонтированную
  // публичную страницу в `isLoading` (#1789). `resetQueries()` не подходит: он
  // возвращает `initialData` прошлого пользователя (кэш воркспейса фильтров) —
  // утечка данных между сессиями (AUD-005).
  queryClient.getMutationCache().clear();
  queryClient.removeQueries({
    predicate: (query) => !(query.meta?.publicSession === true && query.isActive()),
  });
  clearSavedListFilters(previousUserId);
  for (const handler of handlers) handler(previousUserId);
}
