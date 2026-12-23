import { toast } from 'sonner';
import type { ChatMessage, ForwardedFrom } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { api } from '../api-client.js';
import { openCardViaBridge } from '../lib/card-bridge.js';
import { queryClient } from '../lib/query-client.js';
import type { ChatHostNavigation } from './chat-host.js';
import { chatKeys } from './chat-keys.js';
import { useJumpStore } from './jump-store.js';

/**
 * Клик по «Переслано от» — к оригиналу (вердикт 25.09; общий для пузыря чата
 * и карточки поста канала, #1072): в мессенджере (страница/карточка)
 * навигация ВНУТРИ него — переключиться на беседу-источник/тред, слайдер не
 * открывается; в карточке слайдера это замена её содержимого. Чат карточки
 * сущности открывает мессенджер-карточку поверх (легитимная роль слайдера).
 * Далее jump-запрос подбирает лента целевой беседы (переживает навигацию).
 *
 * Источник недоступен зрителю (#1560): сервер скрывает указатели (null) —
 * сразу тост «Исходная беседа недоступна» без экрана «Выберите беседу»
 * (решение владельца 19.12, канон Telegram). Тот же тост — при переходе в
 * ЧУЖУЮ беседу, ставшую недоступной ПОСЛЕ загрузки копии (исключили из
 * источника): лёгкий GET беседы по id до навигации, роут не переключается
 * на пустую заглушку (ТЗ #1656 п.1).
 */

/** Беседа ещё доступна зрителю? GET :id отдаёт 404 не-участнику; `staleTime: 0`,
 *  чтобы при исключении из беседы-источника сразу показывать тост без устаревшего кэша. */
async function sourceStillAccessible(id: string): Promise<boolean> {
  try {
    await queryClient.fetchQuery({
      queryKey: [...chatKeys.all, 'forward-source-access', id],
      queryFn: () => api(`/chat/conversations/${id}`),
      retry: false,
      staleTime: 0,
    });
    return true;
  } catch {
    return false;
  }
}

export async function jumpToForwardSource(
  message: Pick<ChatMessage, 'conversationId' | 'forwardedFrom'>,
  host: ChatHostNavigation | null,
): Promise<void> {
  const from: ForwardedFrom | null = message.forwardedFrom;
  if (!from) return;
  if (!from.conversationId || !from.messageId) {
    toast(ui.chat.forwardedSourceUnavailable);
    return;
  }
  if (from.conversationId !== message.conversationId) {
    if (!(await sourceStillAccessible(from.conversationId))) {
      toast(ui.chat.forwardedSourceUnavailable);
      return;
    }
    if (host) host.openConversation(from.conversationId, from.threadRootId);
    else openCardViaBridge({ kind: 'messenger', id: from.conversationId });
  }
  useJumpStore.getState().request(from.conversationId, from.messageId, from.threadRootId);
}
