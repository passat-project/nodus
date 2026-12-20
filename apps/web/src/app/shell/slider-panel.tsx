// >300 строк — обоснование (I5): единственная геометрия карточек продукта
// (ADR-0009) — один компонент с неразрывной хореографией раскрытия и
// закрытия (FLIP из источника, фазы гашения контента и схлопывания, сигнал
// cardClosing нижним карточкам), стеком Esc и фокус-трапом: всё это делит
// panelRef/closingRef/sourceRect одного монтирования. Около половины объёма —
// документация пропсов и канон-комментарии вердиктов владельца; публичное API
// для фич (patterns.md) — этот файл, разнос дробил бы разрешённый путь.
import {
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { inputModality } from '../../shared/lib/input-modality.js';
import { hasOpenPopperLayer, isEscapePassthrough } from '../../shared/lib/overlay-layers.js';
import { isModalLayerOpen } from '../../shared/attention/modal-layers.js';
import { PanelExpandedContext } from '../../shared/lib/panel-expanded.js';
import { SurfaceVisibilityProvider } from '../../shared/lib/surface-visibility.js';
import { shellPanelHeight } from '../../shared/desktop/desktop-bridge.js';
import { CardHeaderActionsContext } from './card-header-actions.js';
import { SliderPanelHeader } from './slider-panel-header.js';
import { useRailHidden } from './rail-visibility.js';
import { EDGE_W_COLLAPSED } from './right-rail.js';
import { uiPx } from '../../shared/ui/ui-scale.js';
import { useIsMobile } from '../../shared/lib/use-mobile.js';
import { useShellStore } from './shell-store.js';

/** Стек слайдеров: ESC закрывает только верхнюю панель (§10.2). */
const stack: string[] = [];

/** Rect источника в координатах вьюпорта: строка списка, карточка канбана,
 *  карточка ленты — из getBoundingClientRect на клике. */
export interface SourceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Закрытие панели извне — той же хореографией, что X и Esc (страж закрытия
 *  срабатывает): для владельца, который сам спросил «Уйти?» и получил согласие. */
export interface SliderPanelHandle {
  close: () => void;
}

/** Селектор потенциально фокусируемых элементов внутри слайдера (исключает disabled и hidden-инпуты, W16-04). */
const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Проверяет, доступен ли элемент для фокуса клавиатурой (исключает inert/hidden/aria-disabled, W16-04). */
function isFocusableNode(node: HTMLElement): boolean {
  if (node.hasAttribute('disabled') || node.getAttribute('aria-disabled') === 'true') return false;
  if (node.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  const style = getComputedStyle(node);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

/** Проверяет, перекрыт ли слайдер внешним модальным слоем (реестр или живой DOM, W16-04). */
function hasOpenModalOverlay(): boolean {
  if (isModalLayerOpen()) return true;
  const nodes = document.querySelectorAll(
    '[data-slot="dialog-content"][data-state="open"], [data-slot="sheet-content"][data-state="open"], [data-slot="alert-dialog-content"][data-state="open"], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
  );
  for (const node of nodes) {
    if (node.closest('[data-card-surface]') === null) return true;
  }
  return false;
}

const CLOSE_MS = 200;
const CLOSE_EASE = 'cubic-bezier(0.5, 0, 0.9, 0.4)';
/** Фаза 1 закрытия: контент гаснет за 100 мс, и ТОЛЬКО потом (фаза 2)
 *  оболочка схлопывается в источник (delay в анимации). Мгновенное скрытие
 *  контента одним кадром давало «вспышку на весь экран», а схлопывание с
 *  живым текстом — «отпечаток» текста поверх страницы (баг-вердикты
 *  владельца 15.09.2026). */
const CONTENT_FADE_MS = 100;

/**
 * Детальная панель — общий слой карточки-сущности и ЕДИНСТВЕННАЯ геометрия
 * карточек продукта (ADR-0009, вердикт владельца 2026-09-10): все сущности
 * (задача, проект, письмо, сотрудник) открываются панелью ОДНОГО размера
 * (зазоры периметра 8css внутри хоста: парящий лист со скруглением всех
 * углов, пакет мягкости, вердикт владельца 12.09.2026: «карточка не до
 * самого верха»; в оболочке верх — ПОД строкой панели безрамочного окна
 * (ADR-0055) с тем же зазором — вкладки/⟳/адрес живы при открытой карточке,
 * вердикт владельца 25.11 #1038; правый край хоста = левый край служебной
 * полосы — карточка
 * НЕ накрывает полосу и сужается вместе с мягкой рамой при её раскрытии,
 * план R4) и НАСЛАИВАЮТСЯ друг на друга
 * стеком (хост —
 * CardStackHost, стек в `?cards=`): закрытие верхней возвращает к прежней,
 * смонтированной под ней, — без дёргания геометрии и потери места.
 * Уровней/смещений НЕТ (уровневые inset'ы ломали единство размеров).
 *
 * Открытие — shared-element расширение (FLIP): панель стартует точным rect'ом
 * источника (строка/карточка, по которой кликнули) и за 430 мс доезжает до
 * своей геометрии — связь «кликнул здесь → открылось это» читается без линий
 * поверх контента; контент проявляется с задержкой 160 мс. Без источника
 * (прямая ссылка, палитра, восстановление стека из URL) — сдержанный
 * scale-fade из центра. Закрытие — обратное схлопывание в источник за
 * CLOSE_MS.
 *
 * Хореография (канон, см. nodus-ui-style/references/circuit.md):
 * — анимация строго transform/opacity (композитор): не зависит от занятости
 *   main thread, первое открытие равно повторным;
 * — тяжёлый контент (children) монтируется ПОСЛЕ первого отрисованного кадра
 *   (double rAF): маунт дерева карточки не блокирует старт раскрытия;
 * — затемняющего задника НЕТ (фон страницы цвета не меняет, референс —
 *   слайдер Битрикс24): модальность дают тень slider-shadow и прозрачный
 *   click-catcher (клик мимо панели закрывает её).
 */
export function SliderPanel({
  title,
  headerContent,
  headerActions,
  cardTopbar = false,
  fullscreen = false,
  dormant = false,
  onClose,
  closeGuard,
  ref,
  sourceRect,
  fadeContent = true,
  children,
}: {
  /** Главное название сущности — в хроме слайдера, на видном месте (вердикт
   *  владельца: не внутри карточки, где сливается с описанием). Крошек нет.
   *  ReactNode — чтобы нести маркер-идентичность сущности рядом с именем. */
  title?: ReactNode;
  /** Замена заголовка в хроме (полноэкранная карточка мессенджера: вкладки
   *  Чаты/Чаты задач/Настройка с портами `data-tab-port` вместо названия). */
  headerContent?: ReactNode;
  /** Действия сущности рядом с названием слева (правка/меню) — ReactNode для
   *  прямых потребителей; карточки используют `CardHeaderActionsPortal`. */
  headerActions?: ReactNode;
  /** true — хедер помечается `data-card-topbar`: контур измеряет его вместо
   *  топбара шелла (режим карточки, план messenger-fullscreen). */
  cardTopbar?: boolean;
  /** true — ПОЛНОЭКРАННАЯ геометрия (карточка мессенджера, план
   *  messenger-fullscreen): правый край = край периметра (stripW=0) независимо
   *  от полосы. Полоса при этом НЕ скрывается шеллом — карточка накрывает её
   *  сама, и карточки ПОД ней не меняют геометрию (баг-вердикт владельца
   *  15.09.2026: расширение нижней карточки во время раскрытия верхней). */
  fullscreen?: boolean;
  /** true — карточка СПИТ под верхними карточками стека (issue #63):
   *  content-visibility:hidden на хосте — потомки пропускаются рендерингом
   *  (layout/paint/style), состояние сохраняется (MDN: rendering state
   *  preserved — скролл, вкладки, черновики целы), сам хост (fixed, insets)
   *  продолжает дёшево следовать за полосой. Снимается по cardClosing —
   *  окно гашения контента (CONTENT_FADE_MS) до схлопывания верхней
   *  покрывает раскладку этой карточки до её проявления. Бонус a11y:
   *  накрытые карточки выпадают из tab-order и find-in-page (MDN: skipped
   *  contents not focusable). */
  dormant?: boolean;
  onClose: () => void;
  /** Страж закрытия: `false` — закрытие отменено ДО схлопывания (карточка с
   *  несохранёнными правками сама спрашивает «Уйти?» и по согласию зовёт
   *  `onClose`). Без стража — как прежде. */
  closeGuard?: () => boolean;
  /** `close()` — закрыть панель извне тем же путём, что X и Esc (со стражем). */
  ref?: Ref<SliderPanelHandle>;
  sourceRect?: SourceRect;
  /** false — карточка сама управляет проявлением: её зональные фоны (тёмный
   * чат) рендерятся структурой с первого кадра роста, content-fade получают
   * только текст/контролы зон. Иначе фон зоны появляется вместе с контентом и
   * читается как смена цвета в середине раскрытия (вердикт владельца). */
  fadeContent?: boolean;
  children: ReactNode;
}) {
  const isMobile = useIsMobile();
  const effectiveSourceRect = isMobile ? undefined : sourceRect;
  const id = useId();
  const panelRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [closing, setClosing] = useState(false);
  // Промоушен слоя — ТОЛЬКО на время FLIP-раскрытия (#969): постоянный
  // `will-change: transform` оставлял содержимое карточки растром масштаба
  // источника, и зона «мылилась» до первой paint-инвалидации. Снимается по
  // animationend раскрытия; на закрытии ставится снова перед WAAPI.
  const [flipPromoted, setFlipPromoted] = useState(Boolean(effectiveSourceRect));
  // Слот действий шапки: карточка переносит сюда свои кнопки порталом
  // (#735/#746) — хост стека не знает их состояния.
  const [headerActionsHost, setHeaderActionsHost] = useState<HTMLDivElement | null>(null);
  const closingRef = useRef(false);
  /** Активная WAAPI-анимация закрытия: отменяется, если поверх открыли новую карточку (`dormant`, W16-03). */
  const closeAnimRef = useRef<Animation | null>(null);
  /** Признак отмены закрытия при переходе в `dormant`: `oncancel` не должен вызывать `onClose`. */
  const abortedByDormantRef = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const closeGuardRef = useRef(closeGuard);
  closeGuardRef.current = closeGuard;

  // Если за 300 мс анимации закрытия C1 поверх открыли C2 (`dormant: false → true`),
  // отменяем локальное схлопывание без вызова `onClose`, чтобы C1 не зависла призраком (W16-03).
  useEffect(() => {
    if (!dormant || !closingRef.current) return;
    abortedByDormantRef.current = true;
    const anim = closeAnimRef.current;
    closeAnimRef.current = null;
    anim?.cancel();
    closingRef.current = false;
    setClosing(false);
    if (panelRef.current) {
      panelRef.current.style.willChange = '';
    }
    useShellStore.getState().setCardClosing(false);
  }, [dormant]);
  // Правый край карточки = правый край мягкой рамы = левый край служебной
  // полосы (план R4): полоса ЗА пределами рамы, карточка её не накрывает и
  // сужается синхронно с рамой при раскрытии полосы кнопкой (transition-[right] той
  // же длительности, что transition-[width] полосы). На модуле мессенджер
  // полоса скрыта (useRailHidden) — stripW=0; фулскрин-карточка мессенджера
  // (fullscreen) доходит до края периметра всегда: inset-2 даёт те же 8px,
  // что у рамы, и накрывает полосу собой (план messenger-fullscreen).
  const railHidden = useRailHidden();
  // Окно ассистента — оверлей внутри рамы: геометрию карточек не двигает.
  // На мобильном (< 768px) карточка всегда 100% ширины и высоты (#1283).
  const stripW = isMobile || fullscreen || railHidden ? 0 : EDGE_W_COLLAPSED;
  // Верхняя кромка карточки (#1038, вердикт владельца 25.11): в оболочке —
  // ПОД строкой панели безрамочного окна с тем же зазором периметра (8css),
  // на мобильном — от самого верха экрана (0).
  const cardTop = isMobile ? 0 : uiPx(8) + shellPanelHeight();

  // Признак корня для CSS #948 (полосы таблиц за карточкой не выглядывают в
  // щель рамки): `html[data-slider-open]` в globals.css. Раньше это делал
  // селектор `html:has(section.slider-shadow)` — а `:has()` на корне при
  // живых кандидатах переводит движок в режим полной инвалидации стилей:
  // после раздела с карточкой-слайдером каждый символ, набранный в
  // мессенджере, пересчитывал стили всего документа (замер: ~4300 элементов,
  // 30–80 мс на букву; gotchas frontend.md, «:has() на корне»). Счётчик —
  // карточки стека (ADR-0009) живут одновременно, флаг снимает последняя.
  useEffect(() => {
    const root = document.documentElement;
    const open = Number(root.dataset.sliderCount ?? '0') + 1;
    root.dataset.sliderCount = String(open);
    root.dataset.sliderOpen = '';
    return () => {
      const left = Math.max(0, Number(root.dataset.sliderCount ?? '1') - 1);
      if (left === 0) {
        delete root.dataset.sliderOpen;
        delete root.dataset.sliderCount;
      } else {
        root.dataset.sliderCount = String(left);
      }
    };
  }, []);

  function requestClose() {
    if (closingRef.current) return;
    // Страж отклонил (несохранённые правки): панель не начинает схлопываться —
    // иначе после «Отмена» вопроса она зависла бы закрытой, но в стеке.
    if (closeGuardRef.current?.() === false) return;
    // Сигнал нижним карточкам и контуру шелла: верхняя пошла закрываться —
    // они просыпаются ДО схлопывания (issue #63: lower cards отрисовываются
    // в окне гашения контента, контур перемеряется под уходящей карточкой).
    useShellStore.getState().setCardClosing(true);
    const el = panelRef.current;
    if (!effectiveSourceRect || !el) {
      closeRef.current();
      return;
    }
    closingRef.current = true;
    abortedByDormantRef.current = false;
    setClosing(true);
    // Промоушен на время схлопывания: композитор не пересоздаёт слой
    // каждый кадр, закрытие остаётся плавным; после — снимаем (#969).
    el.style.willChange = 'transform';
    const dst = el.getBoundingClientRect();
    const to = `translate(${effectiveSourceRect.x - dst.x}px, ${effectiveSourceRect.y - dst.y}px) scale(${effectiveSourceRect.width / dst.width}, ${effectiveSourceRect.height / dst.height})`;
    const anim = el.animate(
      [
        { transform: 'none', opacity: 1 },
        { transform: to, opacity: 0.35 },
      ],
      { duration: CLOSE_MS, delay: CONTENT_FADE_MS, easing: CLOSE_EASE, fill: 'both' },
    );
    closeAnimRef.current = anim;
    // Отменённая анимация (cancel() извне, display:none у предка) onfinish
    // НЕ стреляет — без oncancel панель зависала бы в closing навсегда
    // (контент погашен, клики глотаются). Закрытие — строго однократно:
    // cancel уже доигравшей (fill: both) анимации не должен закрыть второй раз.
    // Если отмена вызвана переходом в `dormant` (поверх открылась C2, W16-03),
    // `onClose` НЕ вызываем.
    let closed = false;
    const finishClose = () => {
      if (closed) return;
      closed = true;
      if (closeAnimRef.current === anim) closeAnimRef.current = null;
      el.style.willChange = '';
      if (abortedByDormantRef.current) return;
      closeRef.current();
    };
    anim.onfinish = finishClose;
    anim.oncancel = finishClose;
  }

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;
  useImperativeHandle(ref, () => ({ close: () => requestCloseRef.current() }), []);

  useEffect(() => {
    stack.push(id);
    // Доступность (аудит #45): запоминаем фокус-триггер для возврата,
    // стартовый фокус — на «Закрыть», Tab циклирует внутри панели (trap).
    // Возврат фокуса — ТОЛЬКО при открытии КЛАВИАТУРОЙ (input-modality):
    // иначе строка-источник после Esc получает focus-visible рамку —
    // мышевому пользователю читалось «жирной толстой рамкой» (баг-вердикт
    // 15.09.2026); клавиатурному пользователю возврат обязателен (a11y).
    const openedVia = inputModality();
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (event: KeyboardEvent) => {
      if (stack[stack.length - 1] !== id) return;
      if (event.key === 'Tab') {
        // Если поверх карточки открыт модальный диалог, поповер, селект или Ctrl+K —
        // фокус принадлежит верхнему слою, focus-trap слайдера его не перехватывает (W16-04).
        if (hasOpenPopperLayer() || hasOpenModalOverlay()) return;
        const el = panelRef.current;
        if (!el) return;
        const focusables = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          isFocusableNode,
        );
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement;
        if (event.shiftKey && (active === first || !el.contains(active))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !el.contains(active))) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (event.key !== 'Escape') return;
      // Esc внутри открытого меню/поповера Radix закрывает МЕНЮ, не слайдер:
      // этот слушатель на window видит то же событие ПОСЛЕ document-обработчиков
      // Radix (баблинг document → window), поэтому отфильтровываем обработанное.
      // Исключение (#1311): `prosemirror-view` принудительно вызывает preventDefault()
      // на каждом Escape (keyCode === 27), даже если редактор его не обрабатывал —
      // такие события помечены `markEscapePassthrough` и должны закрывать слайдер.
      if (event.defaultPrevented && !isEscapePassthrough(event)) return;
      if (hasOpenPopperLayer() || hasOpenModalOverlay()) return;
      requestCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    closeButtonRef.current?.focus();
    return () => {
      const index = stack.indexOf(id);
      if (index >= 0) stack.splice(index, 1);
      window.removeEventListener('keydown', onKey);
      // Закрывающаяся карточка ушла из стека — нижние уже отрисованы, режим
      // закрытия снимается (владелец сигнала — панель, которая его подняла).
      useShellStore.getState().setCardClosing(false);
      if (openedVia === 'keyboard') previouslyFocused?.focus();
    };
  }, [id]);

  /** Монтирование тяжёлого контента ПОСЛЕ первого отрисованного кадра панели:
   *  double rAF гарантирует, что хром панели (пустая оболочка) уже отрисован,
   *  анимация раскрытия стартовала и ушла на композитор — синхронный маунт
   *  дерева карточки (десятки мс на первом открытии) не задерживает её кадры. */
  const [contentMounted, setContentMounted] = useState(false);
  useEffect(() => {
    let raf = 0;
    raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => setContentMounted(true));
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  // Раскрытие осело — снимаем промоушен слоя (#969): постоянный `will-change`
  // держал содержимое растром масштаба источника. animationend всплывает и от
  // дочерних content-fade — фильтруем по target; при закрытии промоушен живёт
  // до конца WAAPI. Тем же событием панель объявляется РАСКРЫТОЙ: холсты
  // (React Flow) монтируются только вне scale — иначе ручки меряются rect'ами
  // со масштабом анимации и стрелки идут по верху нод (#857).
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const onEnd = (event: AnimationEvent) => {
      if (event.target !== el || closingRef.current) return;
      if (effectiveSourceRect) setFlipPromoted(false);
      setExpanded(true);
    };
    el.addEventListener('animationend', onEnd);
    // Нет анимации (reduced motion/тесты) — уже раскрыто; таймер — страховка
    // на случай потерянного animationend.
    if (getComputedStyle(el).animationName === 'none') setExpanded(true);
    const fallback = window.setTimeout(() => setExpanded(true), 700);
    return () => {
      el.removeEventListener('animationend', onEnd);
      window.clearTimeout(fallback);
    };
  }, [effectiveSourceRect]);

  /** FLIP-переменные раскрытия: геометрия панели детерминирована (inset-2
   *  внутри хоста, чей правый край = левый край служебной полосы, ADR-0009 +
   *  план R4), поэтому дельты считаются без замеров; анимация — CSS @keyframes
   *  slider-expand (стартует с первого кадра на любом окружении, в отличие от
   *  transition/WAAPI на маунте). */
  const flipStyle: CSSProperties | undefined = effectiveSourceRect
    ? (() => {
        const dst = {
          x: uiPx(8),
          y: cardTop,
          w: window.innerWidth - stripW - uiPx(16),
          h: window.innerHeight - cardTop - uiPx(8),
        };
        return {
          '--flip-tx': `${effectiveSourceRect.x - dst.x}px`,
          '--flip-ty': `${effectiveSourceRect.y - dst.y}px`,
          '--flip-sx': `${effectiveSourceRect.width / dst.w}`,
          '--flip-sy': `${effectiveSourceRect.height / dst.h}`,
        } as CSSProperties;
      })()
    : undefined;

  return (
    <div
      /* Хост НЕ ЛОВИТ клики (pointer-events-none): он выше панели оболочки
         (z-50 > z-40) и во всю высоту окна — без этого съедал клики по
         строке панели (вкладки/⟳/адрес) даже при опущенной карточке
         (#1038, вердикт владельца 25.11). Ловят только дети ниже. */
      className="pointer-events-none fixed inset-y-0 left-0 z-50 transition-[right] duration-200 ease-out"
      style={{ right: stripW, contentVisibility: dormant ? 'hidden' : 'visible' }}
    >
      {/* Накрытая карточка (#63) — не видимая поверхность (#770): её ленты,
          квитанции прочтения и попапы обязаны молчать. */}
      <SurfaceVisibilityProvider visible={!dormant}>
        {/* Прозрачный click-catcher вместо затемняющего задника: страница за
          панелью цвета не меняет; клик мимо панели закрывает её. Начинается
          ОТ верхней кромки карточки: строка панели оболочки (вкладки, ⟳,
          адрес) ЛОВУШКОЙ не накрыта — клики до неё доезжают при открытой
          карточке (#1038, вердикт владельца 25.11). */}
        <div
          className="pointer-events-auto absolute inset-x-0 bottom-0 max-md:bottom-(--mobile-nav-h)"
          style={{ top: cardTop }}
          onClick={requestClose}
          aria-hidden="true"
        />
        <CardHeaderActionsContext.Provider value={headerActionsHost}>
          <section
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            /* Карточка — ПОВЕРХНОСТЬ, а не модальный слой (#809): её видимость
               несёт SurfaceVisibilityProvider; реестр modal-layers по этому
               маркеру исключает её из «поверхность перекрыта». */
            data-card-surface=""
            aria-labelledby={title && !headerContent ? `${id}-title` : undefined}
            style={{
              top: isMobile ? undefined : cardTop,
              ...(flipStyle ?? {}),
              willChange: flipPromoted ? 'transform' : undefined,
            }}
            className={cn(
              'pointer-events-auto absolute z-20 flex flex-col overflow-hidden bg-card text-card-foreground',
              isMobile
                ? // Телефон (#1283): карточка — тот же парящий остров (`frame-shadow` в светлой, контур без теней в тёмной).
                  'frame-shadow inset-x-2 top-[max(env(safe-area-inset-top,0px),8px)] bottom-(--mobile-nav-h) rounded-[18px] border-0 dark:ring-1 dark:ring-border/80'
                : 'slider-shadow right-2 bottom-2 left-2 rounded-2xl border border-border',
              effectiveSourceRect ? 'slider-expand' : 'slider-pop',
            )}
          >
            <SliderPanelHeader
              id={id}
              title={title}
              headerContent={headerContent}
              headerActions={headerActions}
              cardTopbar={cardTopbar}
              isMobile={isMobile}
              hasSourceRect={Boolean(effectiveSourceRect)}
              closing={closing}
              closeButtonRef={closeButtonRef}
              onClose={requestClose}
              onSetActionsHost={setHeaderActionsHost}
            />
            {/* Холсты внутри узнают, что масштаб анимации снят: React Flow
                монтируется вне scale и меряет ручки правильно с первого кадра
                (`shared/lib/panel-expanded.tsx`). */}
            <PanelExpandedContext.Provider value={expanded}>
              <div
                className={cn(
                  'min-h-0 flex-1 overflow-hidden transition-opacity duration-100',
                  fadeContent && effectiveSourceRect && !closing && 'content-fade',
                  // Фаза 1 закрытия: тело гаснет за 100 мс (см. хром выше).
                  closing && 'opacity-0',
                )}
              >
                {contentMounted ? children : null}
              </div>
            </PanelExpandedContext.Provider>
          </section>
        </CardHeaderActionsContext.Provider>
      </SurfaceVisibilityProvider>
    </div>
  );
}
