import { useEffect, useRef, type RefObject } from 'react';

import { isModalLayerOpen } from '../attention/modal-layers.js';
import { useViewerStore } from '../files/viewer-store.js';
import {
  consumeEscape,
  hasOpenPopperLayer,
  isEscapePassthrough,
  isInHiddenTab,
  queryVisibleDialogs,
} from '../lib/overlay-layers.js';
import { useChatDrafts } from './chat-drafts.js';
import { useForwardPending } from './forward-pending.js';
import { useMediaLightboxStore } from './media-lightbox-store.js';
import { useSelectionStore } from './selection-store.js';

/**
 * Снимает верхний активный режим композера (`pendingForward` → `reply` → `edit`)
 * для указанного `scope` по единому приоритету с `handleRichChatKeyDown` и `composerKeyDown`.
 * Возвращает `true`, если режим был активен и сброшен.
 */
export function dismissComposerMode(scope: string): boolean {
  if (useForwardPending.getState().pendings[scope]) {
    useForwardPending.getState().clear(scope);
    return true;
  }
  const draft = useChatDrafts.getState().drafts[scope];
  if (draft?.reply) {
    useChatDrafts.getState().cancelReply(scope);
    return true;
  }
  if (draft?.edit) {
    useChatDrafts.getState().cancelEdit(scope);
    return true;
  }
  return false;
}

/**
 * Закрытие выдвижной панели обсуждения/треда по `Escape` по канону
 * «один Escape = один слой» (#42, #1311, #2007):
 * - слушает `document` в bubble-фазе (ПОСЛЕ редактора `RichChatField`/`ChatComposer`,
 *   но ДО `SliderPanel` и `useMessengerDismiss` на `window`), чтобы первый `Escape`
 *   в композере сбрасывал меню `@упоминаний`, плашку стикеров, пересылку, цитату
 *   ответа или режим правки, а следующий `Escape` закрывал саму панель, не закрывая
 *   вышестоящую беседу или карточку слайдера;
 * - уступает верхним оверлеям: поповерам Radix, модальным слоям, просмотрщикам
 *   вложений/медиа, диалогам поверх нашей поверхности и сторонним полям ввода;
 * - при потере фокуса из редактора (например, клик по шапке/ленте панели) всё равно
 *   первым `Escape` снимает мультивыбор или активный режим композера этой панели,
 *   и только следующим — закрывает саму панель.
 */
export function useDiscussionPaneEscape({
  open,
  containerRef,
  composerScope,
  onClose,
}: {
  /** Открыта ли сейчас выдвижная панель обсуждения/треда. */
  open: boolean;
  /** Контейнер панели для определения родительского `[role="dialog"]` (слайдера). */
  containerRef: RefObject<HTMLElement | null>;
  /** Ключ черновика и мультивыбора активного композера панели (`thread:<id>` / `conversation:<id>`). */
  composerScope: string | null;
  /** Колбэк закрытия самой панели обсуждения/треда. */
  onClose: () => void;
}): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;

    /** Обрабатывает `Escape` в bubble-фазе на `document`, соблюдая иерархию слоёв. */
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented && !isEscapePassthrough(event)) return;
      if (
        hasOpenPopperLayer() ||
        isModalLayerOpen() ||
        useViewerStore.getState().target ||
        useMediaLightboxStore.getState().request
      ) {
        return;
      }
      // Сторонние текстовые поля (например, поиск в левой колонке сплита) сами
      // владеют клавишей `Escape`; исключение — `<textarea>` самого композера.
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest('input, select') ||
        (target?.closest('textarea') && !target.closest('[data-composer-row]'))
      ) {
        return;
      }
      // Слойность (ADR-0009, #1992): учитываем только видимые диалоги активной
      // вкладки — если поверх открыта карточка слайдера или диалог, фоновая панель
      // молчит; панель ВНУТРИ верхней карточки закрывается штатно.
      const dialogs = queryVisibleDialogs();
      if (dialogs.length > 0) {
        const top = dialogs[dialogs.length - 1];
        const mine = containerRef.current?.closest('[role="dialog"]') ?? null;
        if (top !== mine) return;
      }
      // Открытые вложенные окна правой панели (витрина вложений, обратные ссылки,
      // избранное чата) активной вкладки лежат поверх панели и забирают Escape первыми (#2007, #1992).
      const surfaceRoot = containerRef.current?.closest('[role="dialog"]') ?? document;
      const hasVisibleSubwindow = Array.from(
        surfaceRoot.querySelectorAll('[data-chat-subwindow-open="true"]'),
      ).some((el) => !isInHiddenTab(el));
      if (hasVisibleSubwindow) return;
      // Внутренний слой панели (мультивыбор или активный режим композера при потере
      // фокуса из редактора) снимается первым `Escape` раньше закрытия самой панели.
      if (composerScope && useSelectionStore.getState().scope === composerScope) {
        event.preventDefault();
        consumeEscape(event);
        useSelectionStore.getState().exit();
        return;
      }
      if (composerScope && dismissComposerMode(composerScope)) {
        event.preventDefault();
        consumeEscape(event);
        return;
      }
      event.preventDefault();
      consumeEscape(event);
      onCloseRef.current();
    };

    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, containerRef, composerScope]);
}
