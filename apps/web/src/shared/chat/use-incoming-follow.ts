import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

import {
  isUserActive,
  isWindowAttentive,
  subscribeAttention,
} from '../attention/attention-store.js';
import { isModalLayerOpen } from '../attention/modal-layers.js';
import { useSurfaceVisible } from '../lib/surface-visibility.js';
import { isScrollAnimating } from './scroll-owner.js';
import { useScrollEndStore } from './scroll-end-store.js';
import { backgroundUnreadScrollTop } from './unread-scroll-margin.js';

/** Минимум, который нужен догону: идентификатор строки и её автор. Шире
 *  `ChatMessage` — тот же канон работает и в ленте ИИ-ассистента (#899). */
export interface FollowItem {
  id: string;
  author: { id: string };
}

/**
 * Догон входящих сообщений (#132, фидбек пилотов; модель Telegram): пока
 * пользователь У НИЗА ленты — каждое чужое сообщение докручивает ленту в
 * конец тем же каналом, что и своя отправка (scroll-end-store → резидент
 * внутри провайдера примитива). Читает историю (выше низа) — сообщения
 * копятся внизу без дёрганий, счётчик непрочитанных живёт на стрелке.
 *
 * Почему app-layer, а не режим following-bottom примитива: режим живёт в
 * машине состояний node_modules-примитива, его переходы (settling-jump после
 * якоря и т.п.) ненаблюдаемы из приложения; у пилотов догона не было. Здесь
 * решение детерминировано: слушатель скролла держит «у низа» в ref, а
 * layout-effect после ДОБАВЛЕНИЯ чужого сообщения (id последнего изменился,
 * автор — не я) просит догон. Своя отправка догон просит сама (композер).
 *
 * Раунд 5 (баг «первая после F5 реакция дёргает ленту»): любая правка НИЖНЕЙ
 * части ленты (чип реакции на последнем сообщении, правка, мета) растит
 * scrollHeight, а скролл-догон примитива срабатывает только СЛЕДУЮЩИМ
 * кадром (MutationObserver/rAF) — кадр успевает отрисоваться «недокрученным»
 * → видимый рывок. Тот же layout-effect ДО отрисовки дорисовывает scrollTop
 * на прирост высоты, пока пользователь у низа: низ стоит неподвижно до
 * отрисовки, последующий scrollToEnd примитива приходит в ту же точку.
 */

/** Проверяет, имеет ли лента право на автопрокрутку/удержание низа (#1516). */
export function canAutoFollowFeed(surfaceVisible: boolean, ignoreModalLayer = false): boolean {
  return isUserActive() && surfaceVisible && (ignoreModalLayer || !isModalLayerOpen());
}

/** Хук-ссылка на актуальное право автодогона/удержания низа ленты без ре-рендеров (#1516). */
export function useCanAutoFollowRef(ignoreModalLayer = false): RefObject<() => boolean> {
  const surfaceVisible = useSurfaceVisible();
  const visibleRef = useRef(surfaceVisible);
  visibleRef.current = surfaceVisible;
  const checkRef = useRef<() => boolean>(() => false);
  checkRef.current = () => canAutoFollowFeed(visibleRef.current, ignoreModalLayer);
  return checkRef;
}

/** Порог «у низа»: чуть шире 8px примитива — субпиксельные остатки скролла. */
export const NEAR_BOTTOM_PX = 32;

export function isAtBottom(viewport: HTMLElement, tolerance = NEAR_BOTTOM_PX): boolean {
  return viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= tolerance;
}

/**
 * Целевой scrollTop при изменении высоты вьюпорта ленты (#847): поле ввода
 * растёт — вьюпорт сжимается, низ ленты должен остаться видимым; поле
 * уменьшилось — низ следует за полем. Возвращаем АБСОЛЮТНЫЙ «самый низ»
 * (`scrollHeight - clientHeight`), а не приращение: при дробных высотах
 * (масштаб ОС 125 %) накопление дельт по кадрам оставляло щель в пару
 * пикселей — стрелка «вниз» появлялась после удаления текста.
 *
 * «У низа» решается по ГЕОМЕТРИИ ДО изменения (`prevClientHeight`): рост/
 * сжатие вьюпорта само по себе рождает scroll-событие, которое иначе успевает
 * пометить «не у низа» и отменяет пин (баг при очистке поля). Не у низа —
 * не трогаем: чтение истории рост поля сдвигать не должен. Чистая функция.
 */
export function pinnedScrollTop(
  {
    prevClientHeight,
    clientHeight,
    scrollHeight,
    scrollTop,
  }: { prevClientHeight: number; clientHeight: number; scrollHeight: number; scrollTop: number },
  tolerance = NEAR_BOTTOM_PX,
): number | null {
  if (prevClientHeight === clientHeight) return null;
  const atBottomBefore = scrollHeight - scrollTop - prevClientHeight <= tolerance;
  if (!atBottomBefore) return null;
  return Math.max(0, scrollHeight - clientHeight);
}

export function useIncomingFollow({
  scope,
  items,
  meId,
  viewportRef,
  enabled,
  compensateGrowth = true,
  ignoreModalLayer = false,
  backgroundFollow = false,
  unreadAnchorId = null,
  onAfterBackgroundScroll,
  onRevealUnreadAnchor,
}: {
  scope: string;
  items: readonly FollowItem[];
  meId: string | undefined;
  viewportRef: RefObject<HTMLElement | null>;
  /** Выключено, пока ленту ведёт якорь открытия (autoScroll примитива тоже
   *  выключен) — иначе догон перетянет ленту в конец при открытии. */
  enabled: boolean;
  /** Локальная pre-paint компенсация роста scrollHeight у низа. В лентах с
   *  `useFeedWindow` отключается (`false`): удержание низа и компенсацию
   *  преппенда ведёт ОДИН хозяин геометрии (`useFeedWindow` с `pinBottom`),
   *  иначе оба сдвигали бы `scrollTop` при догрузке у низа короткой ленты. */
  compensateGrowth?: boolean;
  /** Истина для самой модальной/оверлей-панели (например, лента ИИ-ассистента),
   *  которая сама регистрируется в `modal-layers` (#1516). */
  ignoreModalLayer?: boolean;
  /** Включить фоновый автодогон к плашке непрочитанных при неактивном/свёрнутом
   *  окне (opt-in для хостов с зажимом непрочитанных и синхронизацией окна, #1569). */
  backgroundFollow?: boolean;
  /** id первого непрочитанного сообщения (плашка или строка) — верхний зажим
   *  фоновой подкрутки в свёрнутом/неактивном окне (#1569). */
  unreadAnchorId?: string | null;
  /** Синхронизация окна ленты (`useFeedWindow.afterScroll`) после фоновой
   *  записи `scrollTop` (вызывается в microtask вне `useLayoutEffect`, #1569). */
  onAfterBackgroundScroll?: () => void;
  /** Показ вытесненного из окна `useFeedWindow` якоря непрочитанных (#1569). */
  onRevealUnreadAnchor?: (messageId: string, onReady: (row: HTMLElement | null) => void) => void;
}): void {
  const atBottomRef = useRef(true);
  /** Пользователь был у низа до прихода фоновой пачки: подкручиваем к новым,
   *  но не выше плашки «Непрочитанные сообщения» с контекстом сверху (#1569). */
  const bgFollowActiveRef = useRef(false);
  /** Отложенная фоновая подкрутка на случай нулевой высоты свёрнутого окна (#1569). */
  const pendingBgCatchupRef = useRef(false);
  /** Защита от самосброса флагов при синхронном scroll-событии от нашей записи scrollTop. */
  const bgWritingRef = useRef(false);
  /** Защита от отложенных microtask-колбэков после размонтирования хоста. */
  const disposedRef = useRef(false);
  const afterScrollQueuedRef = useRef(false);
  const revealingAnchorRef = useRef<string | null>(null);
  const surfaceVisible = useSurfaceVisible();
  const surfaceVisibleRef = useRef(surfaceVisible);
  surfaceVisibleRef.current = surfaceVisible;
  const unreadAnchorIdRef = useRef(unreadAnchorId);
  unreadAnchorIdRef.current = unreadAnchorId;
  const onAfterBgScrollRef = useRef(onAfterBackgroundScroll);
  onAfterBgScrollRef.current = onAfterBackgroundScroll;
  const onRevealAnchorRef = useRef(onRevealUnreadAnchor);
  onRevealAnchorRef.current = onRevealUnreadAnchor;

  /** Откладывает `afterScroll` (`flushSync`) из `useLayoutEffect` в microtask (#1569). */
  const scheduleAfterBgScroll = useCallback((): void => {
    if (!onAfterBgScrollRef.current || afterScrollQueuedRef.current) return;
    afterScrollQueuedRef.current = true;
    queueMicrotask(() => {
      afterScrollQueuedRef.current = false;
      if (!disposedRef.current) onAfterBgScrollRef.current?.();
    });
  }, []);

  /**
   * Подкручивает ленту в фоне/свёрнутом окне так, чтобы 1–5 новых сообщений были
   * видны до низа, а пачка больше экрана (например, 100) останавливалась на
   * плашке «Непрочитанные сообщения» с контекстом старых сообщений сверху (#1569).
   */
  const applyBackgroundCatchup = useCallback(
    (fallbackMessageId?: string): void => {
      const viewport = viewportRef.current;
      if (!viewport || !enabled || !backgroundFollow) return;
      if (viewport.clientHeight <= 0) {
        pendingBgCatchupRef.current = true;
        return;
      }
      const anchorId = unreadAnchorIdRef.current;
      const targetAnchorId = anchorId ?? fallbackMessageId ?? null;
      const dividerEl = viewport.querySelector<HTMLElement>('[data-divider-for]');
      const matchingDivider =
        dividerEl && (anchorId === null || dividerEl.getAttribute('data-divider-for') === anchorId)
          ? dividerEl
          : null;
      const anchorEl =
        matchingDivider ??
        (targetAnchorId
          ? viewport.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(targetAnchorId)}"]`)
          : null);
      // Если якорь непрочитанных вытеснен за верхнюю границу `useFeedWindow`,
      // не прыгаем в самый низ — просим окно смонтировать якорь и позиционируемся на нём.
      if (targetAnchorId !== null && anchorEl === null) {
        const reveal = onRevealAnchorRef.current;
        if (reveal && revealingAnchorRef.current !== targetAnchorId) {
          revealingAnchorRef.current = targetAnchorId;
          pendingBgCatchupRef.current = false;
          queueMicrotask(() => {
            if (disposedRef.current || !bgFollowActiveRef.current) {
              revealingAnchorRef.current = null;
              return;
            }
            reveal(targetAnchorId, (row) => {
              revealingAnchorRef.current = null;
              const liveViewport = viewportRef.current;
              if (!liveViewport || !bgFollowActiveRef.current || liveViewport.clientHeight <= 0) {
                pendingBgCatchupRef.current = true;
                return;
              }
              const liveDivider = liveViewport.querySelector<HTMLElement>('[data-divider-for]');
              const matchingLiveDivider =
                liveDivider && liveDivider.getAttribute('data-divider-for') === targetAnchorId
                  ? liveDivider
                  : null;
              const liveTarget = matchingLiveDivider ?? row;
              if (!liveTarget) return;
              const top = backgroundUnreadScrollTop(liveViewport, liveTarget);
              if (top === null) return;
              // Фоновая дотяжка двигает ленту только вперёд к новым сообщениям и никогда
              // не отбрасывает назад в прошлое к давно пройденному якорю (#1611).
              if (top > liveViewport.scrollTop) {
                bgWritingRef.current = true;
                liveViewport.scrollTop = top;
                bgWritingRef.current = false;
              }
              atBottomRef.current = isAtBottom(liveViewport);
              if (isUserActive()) bgFollowActiveRef.current = false;
            });
          });
        } else if (!reveal) {
          pendingBgCatchupRef.current = true;
        }
        return;
      }
      const targetTop = backgroundUnreadScrollTop(viewport, anchorEl);
      if (targetTop === null) {
        pendingBgCatchupRef.current = true;
        return;
      }
      pendingBgCatchupRef.current = false;
      if (targetTop > viewport.scrollTop) {
        bgWritingRef.current = true;
        viewport.scrollTop = targetTop;
        bgWritingRef.current = false;
        scheduleAfterBgScroll();
      }
      atBottomRef.current = isAtBottom(viewport);
      if (isUserActive()) bgFollowActiveRef.current = false;
    },
    [backgroundFollow, enabled, scheduleAfterBgScroll, viewportRef],
  );

  useEffect(() => {
    disposedRef.current = false;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onScroll = (): void => {
      if (bgWritingRef.current) return;
      const bottom = isAtBottom(viewport);
      atBottomRef.current = bottom;
      if (bottom) {
        pendingBgCatchupRef.current = false;
      } else if (isUserActive()) {
        // Реальная прокрутка истории пользователем отменяет фоновый догон.
        bgFollowActiveRef.current = false;
        pendingBgCatchupRef.current = false;
        revealingAnchorRef.current = null;
      }
    };
    onScroll();
    viewport.addEventListener('scroll', onScroll, { passive: true });
    // Поле ввода выросло/уменьшилось → высота вьюпорта изменилась. Пока
    // пользователь у низа, лента остаётся на дне: низ сообщений не уезжает
    // под композер, стрелка «вниз» не появляется (#847). RO-колбэк приходит
    // после раскладки и до отрисовки — сдвиг не виден кадром.
    let prevClientHeight = viewport.clientHeight;
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            const height = viewport.clientHeight;
            // Окно свернулось до нулевой высоты (0×0): не пишем `scrollTop = scrollHeight`,
            // только запоминаем `prevClientHeight = 0` для последующего разворота (#1611).
            if (height <= 0) {
              prevClientHeight = height;
              return;
            }
            // Окно развернулось из свёрнутого состояния 0×0 или вкладка вернулась из `<Activity>`:
            // дотягиваем фоновые сообщения до плашки либо держим низ, если были у низа (Р7 #1992).
            if (prevClientHeight <= 0 && height > 0) {
              prevClientHeight = height;
              if (pendingBgCatchupRef.current) {
                applyBackgroundCatchup();
              } else if (atBottomRef.current && !isScrollAnimating(viewport)) {
                viewport.scrollTop = Math.max(0, viewport.scrollHeight - height);
              }
              return;
            }
            // Пока идёт плавная анимация скролла/подъёма нового сообщения (#1525),
            // не перезаписываем `scrollTop`, но фиксируем новую высоту вьюпорта.
            if (isScrollAnimating(viewport)) {
              prevClientHeight = height;
              return;
            }
            const top = pinnedScrollTop({
              prevClientHeight,
              clientHeight: height,
              scrollHeight: viewport.scrollHeight,
              scrollTop: viewport.scrollTop,
            });
            prevClientHeight = height;
            if (top !== null) viewport.scrollTop = top;
          });
    observer?.observe(viewport);
    const unsubAttention = subscribeAttention(() => {
      if (isWindowAttentive() && pendingBgCatchupRef.current) {
        applyBackgroundCatchup();
      }
      if (isUserActive()) {
        // Если окно ещё не успело развернуться из 0×0 после клика по попапу либо
        // в полёте асинхронный `reveal` вытесненного якоря, не отменяем отложенную
        // дотяжку — `bgFollowActiveRef` сбросится по её завершении (#1611).
        if (viewport.clientHeight > 0 && revealingAnchorRef.current === null) {
          bgFollowActiveRef.current = false;
          pendingBgCatchupRef.current = false;
        }
      }
    });
    return () => {
      disposedRef.current = true;
      unsubAttention();
      viewport.removeEventListener('scroll', onScroll);
      observer?.disconnect();
    };
  }, [applyBackgroundCatchup, viewportRef]);

  // Поверхность снова стала видимой после накрытия карточкой/вкладкой —
  // дотягиваем отложенную фоновую пачку до плашки непрочитанных (#1569).
  useLayoutEffect(() => {
    if (backgroundFollow && surfaceVisible && pendingBgCatchupRef.current) {
      applyBackgroundCatchup();
    }
  }, [applyBackgroundCatchup, backgroundFollow, surfaceVisible]);

  // Как только `useUnreadDivider` вставил свежую плашку в фоне — уточняем
  // фоновый скролл уже с учётом её высоты и контекста сверху (#1569).
  useLayoutEffect(() => {
    if (!enabled || !backgroundFollow || !bgFollowActiveRef.current || unreadAnchorId === null) {
      return;
    }
    if (canAutoFollowFeed(surfaceVisibleRef.current, ignoreModalLayer)) return;
    applyBackgroundCatchup(unreadAnchorId);
  }, [applyBackgroundCatchup, backgroundFollow, enabled, ignoreModalLayer, unreadAnchorId]);

  const prevRef = useRef<{ id: string; authorId: string } | null>(null);
  // Набор id прошлого коммита: при удалении последних сообщений хвост откатывается
  // к уже существовавшему чужому сообщению — это не новое входящее (#1525).
  const prevIdsRef = useRef<Set<string>>(new Set());
  useLayoutEffect(() => {
    const prevIds = prevIdsRef.current;
    prevIdsRef.current = new Set(items.map((item) => item.id));
    if (!enabled) return;
    const last = items[items.length - 1];
    if (!last) return;
    const prev = prevRef.current;
    prevRef.current = { id: last.id, authorId: last.author.id };
    if (!prev || prev.id === last.id || prevIds.has(last.id)) return;
    if (last.author.id === meId) return;
    const activeFollow = canAutoFollowFeed(surfaceVisibleRef.current, ignoreModalLayer);
    if (activeFollow) {
      bgFollowActiveRef.current = false;
      pendingBgCatchupRef.current = false;
      revealingAnchorRef.current = null;
      if (!atBottomRef.current) return;
      useScrollEndStore.getState().request(scope, 'auto');
      return;
    }
    // Свёрнуто `[—]` / второй монитор / простой / модалка (#1569): если
    // включён фоновый автодогон и пользователь был у низа, мягко докручиваем к
    // новым сообщениям, останавливаясь на плашке с контекстом сверху.
    if (!backgroundFollow) return;
    if (!atBottomRef.current && !bgFollowActiveRef.current) return;
    bgFollowActiveRef.current = true;
    const firstNewIncoming = items.find((item) => !prevIds.has(item.id) && item.author.id !== meId);
    applyBackgroundCatchup(firstNewIncoming?.id ?? last.id);
  }, [applyBackgroundCatchup, backgroundFollow, items, meId, scope, enabled, ignoreModalLayer]);

  // Pre-paint компенсация роста ленты (раунд 5): после КАЖДОГО рендера, до
  // отрисовки кадра. Высоту помним всегда (и вне enabled — фаза якоря), но
  // применяем только у низа: иначе скомпенсировали бы весь рост загрузки
  // истории при якоре. Убыль высоты (снятие чипа) не компенсируем — там
  // рывка нет: контент уезжает вниз от края, а не обнажается.
  const prevScrollHeightRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!compensateGrowth) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const height = viewport.scrollHeight;
    const prev = prevScrollHeightRef.current;
    prevScrollHeightRef.current = height;
    if (!enabled || prev === null || !atBottomRef.current) return;
    // В фоне/простое/под модалкой компенсация = тот же догон: не удерживаем низ.
    if (
      !isUserActive() ||
      !surfaceVisibleRef.current ||
      (!ignoreModalLayer && isModalLayerOpen())
    ) {
      return;
    }
    const delta = height - prev;
    if (delta > 0) viewport.scrollTop += delta;
  });
}
