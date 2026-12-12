import { isModalLayerOpen } from '../attention/modal-layers.js';
import { desktopDismissPopups, isDesktopShell } from '../desktop/desktop-bridge.js';

/**
 * Реестр хостов открытой беседы (#300): одну беседу держат НЕСКОЛЬКО хостов
 * (лента канала + окно треда + карточка мессенджера). Раньше общий
 * module-level маркер затирался null при анмаунте любого хоста — закрытие
 * окна треда гасило признак «смотрю в беседу», и попапы прилетали в открытый
 * чат. Реестр живёт до последнего хоста; «текущая» — последний заявленный
 * (верхняя карточка/окно поверх страницы — то, на что смотрит пользователь).
 *
 * Уведомления — только попапы десктоп-оболочки (#650): браузерный путь
 * (Notification API, opt-in фоновой вкладки) удалён; здесь остаётся гейт
 * «беседа открыта» для попапов оболочки и тост-контура уведомлений.
 */

interface OpenConversationHost {
  conversationId: string;
  /** Прокручена ли лента хоста до самого низа (зона автодогона, #1460). */
  isAtBottom?: () => boolean;
}

const openConversationHosts: OpenConversationHost[] = [];

/**
 * Заявить беседу открытой (хост ленты/треда/карточки); возвращает release —
 * вызвать на анмаунте. Открыл беседу — попапы оболочки этой беседы гаснут,
 * не висят устаревшими (модель Telegram unlinkHistory); вне оболочки тихо.
 * Опциональный `isAtBottom` (#1460) позволяет гейту уведомлений отличать
 * «читаю низ ленты» (тишина) от «открутил вверх в историю» (попапы приходят).
 */
export function acquireOpenConversation(
  conversationId: string,
  options?: { isAtBottom?: () => boolean },
): () => void {
  const host: OpenConversationHost = { conversationId, isAtBottom: options?.isAtBottom };
  openConversationHosts.push(host);
  if (isDesktopShell()) {
    void desktopDismissPopups(conversationId);
  }
  return () => {
    const i = openConversationHosts.indexOf(host);
    if (i !== -1) openConversationHosts.splice(i, 1);
  };
}

/** Открытая беседа (глушит её тосты и попапы; B6 — читает toast-стор). */
export function getOpenConversation(): string | null {
  // Накрытая модальным слоем беседа «не открыта» (#809): пользователь смотрит
  // в окно/просмотрщик, а не в ленту — попап по беседе обязан прийти. Реестр
  // хостов снимает сам `useConversationHost`; проверка здесь закрывает окно
  // между мутацией DOM и эффектом React.
  if (isModalLayerOpen()) return null;
  return openConversationHosts.length > 0
    ? openConversationHosts[openConversationHosts.length - 1]!.conversationId
    : null;
}

/**
 * Открыта ли беседа прямо у самого низа ленты (#1460, модель Telegram):
 * тишина для входящих действует только в зоне автодогона; если пользователь
 * прокрутил ленту вверх (хоть один хост с viewport не у низа) — возвращаем
 * `false`, чтобы пришло всплывающее уведомление.
 */
export function isOpenConversationAtBottom(conversationId: string): boolean {
  if (getOpenConversation() !== conversationId) return false;
  for (const host of openConversationHosts) {
    if (host.conversationId === conversationId && host.isAtBottom && !host.isAtBottom()) {
      return false;
    }
  }
  return true;
}

/** Сброс реестра (только тесты): детерминированное «ничего не открыто». */
export function resetOpenConversationRegistry(): void {
  openConversationHosts.length = 0;
}
