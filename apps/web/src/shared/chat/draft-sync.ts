import { api } from '../api-client.js';
import { queryClient } from '../lib/query-client.js';
import { currentSessionEpoch } from '../lib/session-epoch.js';
import { registerSessionReset } from '../session-reset.js';
import { useChatDrafts } from './chat-drafts.js';
import { invalidateConversationLists } from './conversation-list-invalidation.js';
import { toWireText } from './composer-mention-registry.js';
import { MESSAGE_TEXT_LIMIT } from './composer-submit.js';

/**
 * Серверная синхронизация черновика — ТОЛЬКО НА УХОДЕ из беседы (вердикт
 * владельца 25.09: «онлайн-трансляция набранного текста не нужна»). Живого
 * debounce НЕТ: во время набора сервер ничего не получает, поэтому и метка
 * «Черновик», и подъём беседы в списке появляются только после ухода —
 * от серверного draft в conversationListItem.
 *
 * Точки фиксации (все — уход):
 * - переключение беседы / размонтирование композера (flushDraftSync из
 *   cleanup-эффекта композера с зависимостью [focusId]: React вызывает
 *   ПРЕДЫДУЩИЙ cleanup и при переиспользовании компонента со сменой focusId,
 *   и при размонтировании — модель Bitrix24 «черновик фиксируется уходом»);
 * - скрытие вкладки (visibilitychange hidden) и закрытие страницы
 *   (pagehide) — единственные надёжные события исчезновения вкладки;
 *   слушатели ставятся ОДИН РАЗ при инициализации модуля (замечание
 *   валидатора 25.09: ленивая установка оставляла свежую сессию без защиты).
 *
 * Пустой текст = УДАЛЕНИЕ серверного черновика (PUT text:''): отправляется,
 * если для беседы ранее уходил непустой черновик (lastSent), — иначе снятая
 * в поле метка висела бы вечно (дефект приёмки 25.09). Повторный пустой
 * уход не шлётся (дедуп lastSent === '').
 *
 * Режим ПРАВКИ сообщения черновик не пишет вовсе (вердикт 25.09).
 * Серверный контракт не менялся (PUT /chat/conversations/:id/draft).
 * Защиты: дедупликация неизменного текста (lastSent с привязкой к scopeKey
 * `conversation:`/`feed:`), in-flight отменяется AbortController (последняя
 * попытка выигрывает), сброс при смене сессии (`registerSessionReset`),
 * ошибка сети не трогает локальный слой — он первичен.
 *
 * Тредовые черновики (thread:…) — только локальные: серверный черновик один
 * на беседу на пользователя (модель Telegram).
 */

interface SyncedDraftEntry {
  scopeKey: string;
  text: string;
}

const inflight = new Map<string, AbortController>();
const lastSent = new Map<string, SyncedDraftEntry>();

function scopeConversationId(scopeKey: string): string | null {
  if (scopeKey.startsWith('conversation:')) return scopeKey.slice('conversation:'.length);
  if (scopeKey.startsWith('feed:')) return scopeKey.slice('feed:'.length);
  return null;
}

/** Сбрасывает состояние синхронизации черновиков при выходе или смене аккаунта (#1711). */
export function resetDraftSync(): void {
  for (const controller of inflight.values()) {
    controller.abort();
  }
  inflight.clear();
  lastSent.clear();
}

/** Отправляет черновик на сервер и возвращает true только при успешном сохранении. */
async function putDraft(conversationId: string, scopeKey: string, text: string): Promise<boolean> {
  inflight.get(conversationId)?.abort();
  const controller = new AbortController();
  const epoch = currentSessionEpoch();
  inflight.set(conversationId, controller);
  try {
    await api<unknown>(`/chat/conversations/${conversationId}/draft`, {
      method: 'PUT',
      body: { text },
      signal: controller.signal,
      // #132: flush на pagehide должен пережить закрытие вкладки.
      keepalive: true,
    });
    if (epoch !== currentSessionEpoch()) return false;
    lastSent.set(conversationId, { scopeKey, text });
    return true;
  } catch {
    // abort/сеть: локальный слой первичен, следующий уход перезапишет сервер.
    return false;
  } finally {
    if (inflight.get(conversationId) === controller) inflight.delete(conversationId);
  }
}

/** Отметить «сервер уже хранит этот текст» без отправки (реконсилейшн #132):
 *  без неё очистка гидрированного черновика упиралась бы в lastSent-дедуп
 *  («'' === ''» — очистка не уходит) и метка висела вечно. */
export function markDraftSynced(conversationId: string, text: string, scopeKey?: string): void {
  const prevScope = lastSent.get(conversationId)?.scopeKey;
  lastSent.set(conversationId, {
    scopeKey: scopeKey ?? prevScope ?? `conversation:${conversationId}`,
    text,
  });
}

/**
 * Реконсилейшн серверного черновика при открытии беседы (#132, баг «залипший
 * Огонёк»): локального черновика нет, а сервер хранит непустой (с другого
 * устройства или из сессии с потерянным PUT) — гидрируем локальный слой.
 * Черновик становится виден в композере и убирается штатно (мультидевайс:
 * стирать чужое PUT ''-ом при открытии нельзя). Вызывать ДО рендера
 * композера (инициализатор состояния в ленте-хозяине), чтобы поле получило
 * текст сразу. Локальный слой первичен: свой черновик/режим правки не трогаем.
 */
export function reconcileServerDraft(
  scopeKey: string,
  conversation: { draft?: { text: string } | null } | null,
): void {
  const conversationId = scopeConversationId(scopeKey);
  if (!conversationId) return;
  const text = conversation?.draft?.text ?? '';
  if (!text) return;
  const local = useChatDrafts.getState().drafts[scopeKey];
  if (local?.text || local?.edit) return;
  useChatDrafts.getState().restoreFromWire(scopeKey, text);
  markDraftSynced(conversationId, text, scopeKey);
}

/** Что отправлять при уходе из scope: null — отправки нет (не беседа, режим
 *  правки, текст сверх лимита (PUT упал бы 422 — раунд 3; черновик живёт
 *  локально до усечения), либо текст не менялся с последней отправки — дедуп). */
function flushPlan(
  scopeKey: string,
): { conversationId: string; scopeKey: string; text: string } | null {
  const conversationId = scopeConversationId(scopeKey);
  if (!conversationId) return null;
  const draft = useChatDrafts.getState().drafts[scopeKey];
  if (draft?.edit) return null;
  // Серверный черновик хранит WIRE-формат (#228): перезагрузка/другое
  // устройство восстанавливает чипы; лимит считается по wire-длине.
  const text = toWireText(draft?.text ?? '', draft?.mentions ?? []);
  if (text.length > MESSAGE_TEXT_LIMIT) return null;
  if (text.length > 0 && (draft?.text ?? '') === '') return null;
  if (text === (lastSent.get(conversationId)?.text ?? '')) return null;
  return { conversationId, scopeKey, text };
}

/** Уход из беседы (переключение/размонтирование композера): фиксируем
 *  черновик текущим текстом поля; пустое поле после непустого черновика шлёт
 *  PUT '' (снятие метки). Resolves true ПОСЛЕ завершения PUT — вызывающий
 *  обновляет список бесед только тогда, когда сервер уже хранит метку
 *  (одновременный refetch обгонял PUT и приходил без неё — дефект приёмки
 *  25.09 «метка появляется только при выходе из модуля»). */
export function flushDraftSync(scopeKey: string): Promise<boolean> {
  const plan = flushPlan(scopeKey);
  if (!plan) return Promise.resolve(false);
  return putDraft(plan.conversationId, plan.scopeKey, plan.text);
}

/** Скрытие вкладки/закрытие страницы: фиксируем все беседы с локальными
 *  черновиками И все, чей черновик уже на сервере (очистка пустым текстом),
 *  сохраняя исходный `scopeKey` (`conversation:` или `feed:`, #1711). */
function flushAllOnLeave(): void {
  const scopeByConv = new Map<string, string>();
  for (const scopeKey of Object.keys(useChatDrafts.getState().drafts)) {
    const cid = scopeConversationId(scopeKey);
    if (cid) scopeByConv.set(cid, scopeKey);
  }
  for (const [conversationId, entry] of lastSent.entries()) {
    if (!scopeByConv.has(conversationId)) {
      scopeByConv.set(conversationId, entry.scopeKey);
    }
  }
  for (const scopeKey of scopeByConv.values()) {
    // #1595: сохранённый черновик поднимает беседу в списке — после успешного
    // PUT перечитываем списки (как это делает cleanup композера при смене беседы).
    void flushDraftSync(scopeKey).then((sent) => {
      if (sent) invalidateConversationLists(queryClient);
    });
  }
}

let leaveListenersInstalled = false;

function installLeaveListeners(): void {
  if (leaveListenersInstalled) return;
  leaveListenersInstalled = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    flushAllOnLeave();
  });
  window.addEventListener('pagehide', () => {
    flushAllOnLeave();
  });
}

// Инициализация модуля (первый импорт композером чата): защита ухода
// «вкладка исчезла» действует сразу, до первого flushDraftSync.
installLeaveListeners();

// Очищаем `inflight` и `lastSent` при logout/смене аккаунта, чтобы черновики
// прежней сессии не перезаписывали черновики следующего пользователя (#1711).
registerSessionReset(() => {
  resetDraftSync();
});
