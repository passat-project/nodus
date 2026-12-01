/**
 * Решение «видно/не видно» для прыжка к сообщению (вердикт владельца
 * 25.09, п.1: переход по цитатам/закрепам НЕ отрывает низ ленты):
 * - цель ПОЛНОСТЬЮ видна в контейнере прокрутки → только вспышка-подсветка,
 *   скролла НЕТ (ноль движения при клике по видимой цитате);
 * - цель не видна (или видна частично) → плавный скролл ВНУТРИ контейнера
 *   ленты с выравниванием по центру, ЗАЖАТЫЙ диапазоном [0, maxScroll]:
 *   центр никогда не требует прокрутки за пределы контента, поэтому низ
 *   ленты остаётся прижат к низу области — «дыры» снизу и пустых зон нет.
 *
 * Почему не scrollIntoView и не scrollToMessage примитива MessageScroller:
 * нативный scrollIntoView скроллит ВСЕ прокручиваемые предки (лента может
 * уехать вместе со страницей), а примитив при align:'center' ДОРАЩИВАЕТ
 * спейсер снизу, чтобы дотянуться до центра — именно так возникала «дыра».
 */

export type RevealOutcome = 'visible' | 'scrolled';

export interface ScrollIntoViewOptions {
  align: 'start' | 'center';
  margin?: number;
  behavior?: ScrollBehavior;
  /**
   * Цель перелёта, когда строки нет в DOM (окно ленты, #1134): scrollTop по
   * таблице окна — окно следует за экраном. Без него перелёт к неотрисованной
   * строке замирает на полпути. null — цели в ленте нет.
   */
  flight?: () => number | null;
  /**
   * Дотянуть окно ленты до блока цели, не трогая прокрутку (`FeedWindowApi.
   * mountAround`). Вызывается, когда этап перелёта по таблице кончился, а
   * строки цели в DOM всё нет: таблица оценочная, в пути окно измеряло блоки,
   * и цель «уплыла». Смонтированная строка ведёт остаток перелёта.
   */
  mount?: () => void;
  /** Программный скролл сменён: окно ленты переставляется к экрану тем же
   *  кадром — на быстром перелёте событие прокрутки опаздывает на кадр. */
  afterScroll?: () => void;
  /** Навигация дошла до цели (не прервана колесом/тачью). */
  onDone?: () => void;
}

/** Допуск на субпиксельные расхождения getBoundingClientRect. */
const EPSILON = 1;
/** Длительность собственной плавной прокрутки (нативная не корректируется). */
const SMOOTH_SCROLL_MS = 320;
/** Дольше этого анимация не длится даже на гигантской истории: пользователь
 *  не ждёт; скорость растёт, но перелёт остаётся видимым движением. */
const MAX_SMOOTH_SCROLL_MS = 640;
/** Комфортная скорость длинного перелёта: мс = расстояние / 10 px за мс. */
const SMOOTH_PX_PER_MS = 10;

/** Длительность: база 320 мс на близких прыжках, на длинных — растёт, но
 *  упирается в потолок 640 мс (гигантский чат не «едет вечность»). */
export function smoothDurationFor(distance: number): number {
  return Math.min(
    MAX_SMOOTH_SCROLL_MS,
    Math.max(SMOOTH_SCROLL_MS, Math.abs(distance) / SMOOTH_PX_PER_MS),
  );
}

/** Цель полностью в области прокрутки (без обрезки сверху/снизу). */
export function isMessageFullyVisible(el: HTMLElement, container: HTMLElement): boolean {
  const c = container.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return r.top >= c.top - EPSILON && r.bottom <= c.bottom + EPSILON;
}

/**
 * Показать цель: 'visible' — уже видна целиком (скролл не трогаем);
 * 'scrolled' — плавный центрирующий скролл внутри контейнера с клампом.
 * Возвращает исход, чтобы вызывающий не решил «скролл = всегда».
 */
export function revealMessage(el: HTMLElement, container: HTMLElement): RevealOutcome {
  if (isMessageFullyVisible(el, container)) return 'visible';
  scrollMessageIntoView(el, container, { align: 'center', behavior: 'smooth' });
  return 'scrolled';
}

/** Узел цели по резолверу (null — цель исчезла из ленты). Узел вне документа
 *  (React пересоздал строку, окно ленты её размонтировало) — тоже null: его
 *  rect нулевой, а доводка по нулевому rect тянула бы ленту к началу. */
function resolveTarget(el: HTMLElement | (() => HTMLElement | null)): HTMLElement | null {
  const node = typeof el === 'function' ? el() : el;
  return node?.isConnected ? node : null;
}

/** Целевой scrollTop для выравнивания цели с клампом [0, maxScroll]
 *  (чистая функция — юнит-тест; и плавная анимация, и авто-режим считают ей). */
export function scrollTopFor(
  el: HTMLElement | (() => HTMLElement | null),
  container: HTMLElement,
  options: Pick<ScrollIntoViewOptions, 'align' | 'margin'>,
): number {
  const node = resolveTarget(el);
  if (!node) return container.scrollTop;
  const c = container.getBoundingClientRect();
  const r = node.getBoundingClientRect();
  const targetTop = r.top - c.top + container.scrollTop;
  const desired =
    options.align === 'start'
      ? targetTop - (options.margin ?? 0)
      : targetTop - (container.clientHeight - r.height) / 2;
  const max = Math.max(0, container.scrollHeight - container.clientHeight);
  return Math.min(Math.max(desired, 0), max);
}

/**
 * Собственная плавная анимация scrollTop (#845): цель — функция, считается
 * КАЖДЫЙ кадр (easeOutCubic, 320–640 мс по расстоянию), null — цель исчезла,
 * замираем. Одна механика и для плашки, и для конца ленты: нативная
 * `behavior:'smooth'` целится один раз по оценочной геометрии и промахивается.
 *
 * Длительность зависит от расстояния, но с потолком (320 → 640 мс): близкий
 * прыжок — привычные 0,3 с, гигантская история — быстрее, но всё же видимым
 * движением, без мгновенного телепорта. Системное «меньше движения» портал НЕ
 * гасит (#1035): веб ведёт себя как десктопная оболочка.
 */
/** Потолок дополнительных этапов перелёта: каждый дотягивает окно ленты до
 *  блока цели и проходит остаток. Хватает с избытком: после первого строка
 *  цели смонтирована, и ведёт уже живая геометрия. */
const MAX_APPROACH_STAGES = 3;
/** Доводка живёт столько кадров (~0,5 с). */
const SETTLE_FRAMES = 30;
/** Доводка ждёт строку цели столько кадров: окно ленты монтирует её на кадр
 *  позже перелёта, а гаснувшая доводка уже ничего не исправит. */
const SETTLE_MISSING_FRAMES = 8;

interface SmoothHooks {
  afterScroll?: () => void;
  onDone?: () => void;
  /** Перелёт к цели вне окна ленты: `live` — строка цели смонтирована,
   *  `mount` — окно дотягивается до её блока. */
  approach?: { live: () => boolean; mount: () => void };
}

function smoothScrollTop(
  container: HTMLElement,
  target: () => number | null,
  hooks: SmoothHooks = {},
): void {
  let startTop = container.scrollTop;
  const first = target();
  if (first === null) return;
  let duration = smoothDurationFor(first - startTop);
  let startedAt = performance.now();
  let stages = 0;
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    container.removeEventListener('wheel', stop);
    container.removeEventListener('touchstart', stop);
  };
  container.addEventListener('wheel', stop, { passive: true });
  container.addEventListener('touchstart', stop, { passive: true });
  const step = (): void => {
    if (stopped) return;
    const want = target();
    if (want === null) {
      stop();
      return;
    }
    const t = Math.min(1, (performance.now() - startedAt) / duration);
    const ease = 1 - (1 - t) ** 3;
    container.scrollTop = startTop + (want - startTop) * ease;
    hooks.afterScroll?.();
    if (t < 1) {
      requestAnimationFrame(step);
      return;
    }
    // Этап кончился, а строка цели так и не смонтирована: таблица окна
    // оценочная — в пути окно измеряло блоки, и цель «уплыла» дальше. Окно
    // дотягивается до блока цели, остаток проходится новым этапом — уже по
    // живой геометрии строки.
    const approach = hooks.approach;
    if (approach && !approach.live() && stages < MAX_APPROACH_STAGES) {
      stages += 1;
      approach.mount();
      startTop = container.scrollTop;
      startedAt = performance.now();
      duration = smoothDurationFor((target() ?? startTop) - startTop);
      requestAnimationFrame(step);
      return;
    }
    container.scrollTop = target() ?? container.scrollTop; // снап по живой геометрии
    hooks.afterScroll?.();
    stop();
    hooks.onDone?.();
  };
  requestAnimationFrame(step);
}

/** Плавный скролл в конец ленты (стрелка без плашки: всё прочитано или
 *  лента без границы). Та же анимация, что у переезда плашки, — иначе
 *  повторное нажатие стрелки телепортировало ленту (#845, фидбек владельца). */
export function scrollToEndSmooth(container: HTMLElement): void {
  smoothScrollTop(container, () => Math.max(0, container.scrollHeight - container.clientHeight));
}

/**
 * Программный скролл к сообщению ВНУТРИ контейнера с клампом [0, maxScroll]
 * (раунд 4). Канон для ВСЕХ якорных скроллов чата (якорь непрочитанных,
 * jump-цель открытия, стрелка «вниз»): примитивный scrollToMessage при
 * align:start/center ДОРАЩИВАЕТ спейсер ПОД контентом, когда цель в последнем
 * экране, — между последним пузырём и композером вырастает пустота, которая
 * не смывается обычной прокруткой (вердикт владельца раунда 4: «огромный
 * зазор под Просмотрено»). Кламп держит низ ленты прижатым к низу области.
 *
 * Доводка: высота ленты живая (вложения, шрифт, окно ленты меряет блоки),
 * поэтому первый скролл может сесть неточно; короткая rAF-петля (~0.5 c)
 * доводит scrollTop по живой геометрии цели и гаснет. Пользовательский
 * скролл (колесо/тач) прерывает коррекцию немедленно.
 *
 * Плавный режим (#845) — та же логика, но сразу: собственная анимация с
 * пересчётом цели КАЖДЫЙ кадр (easeOutCubic). Нативная `behavior:'smooth'`
 * целится один раз по оценочной геометрии и промахивается — к концу
 * навигации лента должна быть уже отрисована и стоять точно на цели.
 *
 * Окно ленты (#1134): в DOM только блоки у экрана, поэтому цель далёкого
 * перелёта может быть не смонтирована. Пока строки нет, ведёт `flight` —
 * scrollTop по таблице окна, — а `afterScroll` каждый кадр переставляет окно
 * к экрану (иначе на быстром перелёте мелькает распоркой). Строка
 * смонтировалась — живая геометрия берёт своё. Без `flight` перелёт к
 * несмонтированной строке замирает там, где едет. Этап по таблице кончился,
 * а строки нет — окно дотягивается до блока цели (`mount`), и остаток
 * проходится новым этапом по живой строке.
 */
export function scrollMessageIntoView(
  el: HTMLElement | (() => HTMLElement | null),
  container: HTMLElement,
  options: ScrollIntoViewOptions,
): void {
  // Резолвер, а не узел: во время анимации React может пересоздать строку
  // (рефеч/прочтения), захваченный DOM-узел «отсыхает» (rect → 0) и цель
  // уезжает в начало. Перезапрос каждый кадр держит цель живой (#845).
  // Цель исчезла совсем (плашку сняло прочтение) — ЗАМИРАЕМ там, где едем:
  // продолжать кривую нельзя, «нулевая» цель вернула бы ленту к startTop.
  const live = (): number | null => {
    const node = resolveTarget(el);
    return node ? scrollTopFor(node, container, options) : null;
  };
  if (options.behavior === 'smooth') {
    const flight = options.flight;
    smoothScrollTop(container, flight ? () => live() ?? flight() : live, {
      afterScroll: options.afterScroll,
      approach: flight
        ? { live: () => live() !== null, mount: options.mount ?? (() => undefined) }
        : undefined,
      onDone: flight
        ? () => {
            options.onDone?.(); // дошли: вспышка у цели сразу, не после доводки
            settleByGeometry(el, container, options);
          }
        : options.onDone,
    });
    return;
  }
  container.scrollTo({ top: scrollTopFor(el, container, options), behavior: 'auto' });
  options.afterScroll?.();
  settleByGeometry(el, container, options);
}

/** Доводка по живой геометрии: короткая rAF-петля (~0,5 с), гаснет сама;
 *  пользовательский скролл (колесо/тач) прерывает немедленно. Строки цели
 *  нет в DOM — ждёт её несколько кадров (окно ленты монтирует строку на кадр
 *  позже), затем гаснет. */
function settleByGeometry(
  el: HTMLElement | (() => HTMLElement | null),
  container: HTMLElement,
  options: ScrollIntoViewOptions,
): void {
  let frames = 0;
  let missing = 0;
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    container.removeEventListener('wheel', stop);
    container.removeEventListener('touchstart', stop);
  };
  container.addEventListener('wheel', stop, { passive: true });
  container.addEventListener('touchstart', stop, { passive: true });
  const tick = (): void => {
    const node = resolveTarget(el);
    if (stopped || frames > SETTLE_FRAMES || missing > SETTLE_MISSING_FRAMES) {
      stop();
      return;
    }
    frames += 1;
    if (!node) {
      missing += 1;
      requestAnimationFrame(tick);
      return;
    }
    missing = 0;
    const c = container.getBoundingClientRect();
    const r = node.getBoundingClientRect();
    const want =
      options.align === 'start'
        ? c.top + (options.margin ?? 0)
        : c.top + (container.clientHeight - r.height) / 2;
    const delta = r.top - want;
    if (Math.abs(delta) > 2) {
      const max = Math.max(0, container.scrollHeight - container.clientHeight);
      container.scrollTop = Math.min(Math.max(container.scrollTop + delta, 0), max);
      options.afterScroll?.();
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
