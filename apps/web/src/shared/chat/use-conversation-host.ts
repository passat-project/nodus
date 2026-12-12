import { useEffect, type RefObject } from 'react';

import { useModalLayerCovered } from '../attention/modal-layers.js';
import { useSurfaceVisible } from '../lib/surface-visibility.js';
import { useConvRoom } from '../socket/use-conv-room.js';
import { acquireOpenConversation } from './open-conversation.js';
import { isAtBottom } from './use-incoming-follow.js';

/**
 * Хост ленты беседы (лента, тред, заметки, «Новости» — в мессенджере,
 * карточке задачи, письма, сотрудника): беседа «открыта» для гейта
 * уведомлений (#124/#300) И подписана на свою WS-комнату (#351) — без
 * комнаты не доходят прочтения (галочки отправителя), «печатает…»,
 * реакции, закрепы. Оба реестра со счётчиком хостов: уход одного хоста не
 * гасит другой. Каждый новый хост ленты обязан вызывать этот хук.
 *
 * Видимость поверхности (#770): накрытая карточка (dormant в стеке) беседу
 * «не открывает» — попапы этой беседы продолжают приходить, а квитанции
 * прочтения молчат. Возврат карточки на вид — снова открыта (и попапы
 * гасятся, модель Telegram unlinkHistory). WS-комната живёт всегда.
 *
 * Модальный слой (#809) — вторая ось накрытия: пока поверх чата открыт
 * просмотрщик/кинозал/окно Radix, беседа не «открыта» (попап приходит), а
 * закрытие слоя возвращает её на вид и штатно гасит попапы.
 *
 * Позиция скролла (#1460): если передан `viewportRef`, гейт уведомлений
 * проверяет, находится ли читатель у самого низа (`isAtBottom`). При
 * прокрутке вверх выше зоны автодогона уведомления приходят (модель Telegram).
 */
export function useConversationHost(
  conversationId: string | null | undefined,
  viewportRef?: RefObject<HTMLElement | null>,
): void {
  const surfaceVisible = useSurfaceVisible();
  const covered = useModalLayerCovered();
  useEffect(() => {
    if (!conversationId || !surfaceVisible || covered) return undefined;
    if (!viewportRef) return acquireOpenConversation(conversationId);
    return acquireOpenConversation(conversationId, {
      isAtBottom: () => {
        const viewport = viewportRef.current;
        return viewport ? isAtBottom(viewport) : true;
      },
    });
  }, [conversationId, surfaceVisible, covered, viewportRef]);
  useConvRoom(conversationId);
}
