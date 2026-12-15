import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

import { isUserActive } from '../attention/attention-store.js';
import { isModalLayerOpen } from '../attention/modal-layers.js';
import { useSurfaceVisible } from '../lib/surface-visibility.js';
import { isScrollAnimating } from './scroll-owner.js';
import { useScrollEndStore } from './scroll-end-store.js';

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
}): void {
  const atBottomRef = useRef(true);
  const surfaceVisible = useSurfaceVisible();
  const surfaceVisibleRef = useRef(surfaceVisible);
  surfaceVisibleRef.current = surfaceVisible;

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onScroll = (): void => {
      atBottomRef.current = isAtBottom(viewport);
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
    return () => {
      viewport.removeEventListener('scroll', onScroll);
      observer?.disconnect();
    };
  }, [viewportRef]);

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
    if (!atBottomRef.current) return;
    // Фон/трей/бездействие/модалка/скрытая вкладка (#770, #1516): лента не
    // дёргается и не уезжает в конец под ушедшим пользователем — новые сообщения
    // копятся ниже сгиба со стрелкой, как в Telegram.
    if (
      !isUserActive() ||
      !surfaceVisibleRef.current ||
      (!ignoreModalLayer && isModalLayerOpen())
    ) {
      return;
    }
    useScrollEndStore.getState().request(scope, 'auto');
  }, [items, meId, scope, enabled, ignoreModalLayer]);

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
