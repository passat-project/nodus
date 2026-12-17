/**
 * Модель раскладки стенда ленты (#1134): jsdom не считает layout. Модель читает
 * РЕАЛЬНУЮ структуру DOM стенда (сентинел, распорки, блоки окна, метка
 * просмотров) и живые высоты распорок из `style` — как браузер. Экранное
 * положение элемента — координата контента минус прокрутка; `scrollTop`
 * режется по высоте прокрутки — тоже как в браузере (порядок «распорки →
 * сдвиг» проверяется честно).
 *
 * Блок — `rows` рядов по ROW_H с зазором колонки; `extraOf` — дополнительная
 * высота блока (дата-чип, картинка). Кадры (rAF), ResizeObserver и
 * IntersectionObserver — ручные (заглушки ставятся импортом модуля).
 */

export const ROW_H = 40;
export const SENTINEL_H = 20;
export const VIEWS_H = 24;
export const GAP = 12;
const STRIP_H = 16;
/** Верх вьюпорта на странице (px) — над лентой шапка приложения. */
export const VIEWPORT_TOP = 150;

type Box = { top: number; height: number };

export class FeedLayout {
  /** Дополнительная высота блока над его рядами (дата-чип, картинка). */
  readonly extraOf = new Map<string, number>();
  /** Зазор, переданный хостом пропом (до замера колонки). */
  readonly declaredGap: number;
  /** Верх вьюпорта на странице (px): в приложении над лентой шапка, и rect
   *  элементов приходит в координатах СТРАНИЦЫ — как в браузере. */
  readonly viewportTop: number;
  scrollTop = 0;
  viewportHeight = 600;
  /** Высота контента по последней раскладке. */
  contentHeight = 0;
  private root: Element | null = null;
  private viewport: Element | null = null;
  private static count = 0;

  /** scope — свой на каждый стенд: память высот окна живёт в модуле. */
  constructor(
    readonly gap = GAP,
    readonly scope = `stand-${FeedLayout.count++}`,
    declaredGap = gap,
    viewportTop = VIEWPORT_TOP,
  ) {
    this.declaredGap = declaredGap;
    this.viewportTop = viewportTop;
  }

  attach = (root: Element | null): void => {
    this.root = root;
  };

  setViewport(element: Element): void {
    this.viewport = element;
  }

  owns(element: Element): boolean {
    return element === this.viewport || (this.root !== null && this.root.contains(element));
  }

  /** Браузер посчитал раскладку: прокрутка режется по высоте прокрутки. */
  layout(): void {
    this.measure();
    const max = Math.max(0, this.contentHeight - this.viewportHeight);
    this.scrollTop = Math.min(Math.max(0, this.scrollTop), max);
  }

  private heightOf(element: HTMLElement): number {
    if (element.hasAttribute('data-feed-sentinel')) return SENTINEL_H;
    if (element.hasAttribute('data-views')) return VIEWS_H;
    if (element.hasAttribute('data-feed-spacer')) {
      return Number.parseFloat(element.style.height) || 0;
    }
    const extra = this.extraOf.get(element.getAttribute('data-feed-block') ?? '') ?? 0;
    const rows = element.querySelectorAll('[data-message-id]').length;
    return rows > 0 ? rows * ROW_H + (rows - 1) * this.gap + extra : extra;
  }

  /** Раскладка детей корня контента: верх от начала контента. */
  measure(): Map<Element, Box> {
    const boxes = new Map<Element, Box>();
    const children = this.root ? ([...this.root.children] as HTMLElement[]) : [];
    let y = 0;
    children.forEach((child) => {
      y += Number.parseFloat(child.style.marginTop) || 0;
      const height = this.heightOf(child);
      boxes.set(child, { top: y, height });
      y += height + this.gap;
    });
    this.contentHeight = children.length > 0 ? y - this.gap : 0;
    return boxes;
  }

  rectOf(element: Element): DOMRect {
    if (element === this.viewport) return rect(this.viewportTop, this.viewportHeight);
    if (element.hasAttribute('data-thread-strip')) {
      // Полоса-тумблер поста — нижняя кромка его блока: рост поста (extraOf)
      // сдвигает её вниз вместе с низом блока.
      const stripBlock = element.closest('[data-feed-block]');
      const box = stripBlock ? this.measure().get(stripBlock as HTMLElement) : undefined;
      if (box) {
        const bottom = box.top + box.height - this.scrollTop + this.viewportTop;
        return rect(bottom - STRIP_H, STRIP_H);
      }
    }
    const boxes = this.measure();
    const box = boxes.get(element as HTMLElement);
    if (box) return rect(box.top - this.scrollTop + this.viewportTop, box.height);
    // Ряд внутри блока: ряды одна под другой с зазором колонки.
    const block = element.closest('[data-feed-block]');
    const blockBox = block ? boxes.get(block as HTMLElement) : undefined;
    const rows = block ? [...block.querySelectorAll('[data-message-id]')] : [];
    const index = rows.indexOf(element);
    if (blockBox && index >= 0) {
      return rect(
        blockBox.top + index * (ROW_H + this.gap) - this.scrollTop + this.viewportTop,
        ROW_H,
      );
    }
    return rect(-this.scrollTop + this.viewportTop, 0);
  }

  /** Экранное (от верхнего края вьюпорта) положение элемента; null — нет в DOM. */
  screenTopOf(element: Element | null): number | null {
    return element ? this.rectOf(element).top - this.viewportTop : null;
  }

  /** Экранное положение элемента по селектору; null — нет в DOM. */
  screenTop(selector: string): number | null {
    const element = this.root?.querySelector(selector);
    return this.screenTopOf(element ?? null);
  }

  /** Первый видимый ряд (низ ниже верхнего края экрана). */
  firstVisibleRow(): string | null {
    for (const row of this.root?.querySelectorAll('[data-message-id]') ?? []) {
      if (this.rectOf(row).bottom > this.viewportTop) return row.getAttribute('data-message-id');
    }
    return null;
  }
}

export function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 0,
    width: 0,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

const layouts = new Set<FeedLayout>();
const nativeRect = Element.prototype.getBoundingClientRect;
Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
  for (const layout of layouts) if (layout.owns(this)) return layout.rectOf(this);
  return nativeRect.call(this);
};
/** Стенд отдаёт свою раскладку читателям геометрии (`getBoundingClientRect`). */
export function trackLayout(layout: FeedLayout): void {
  layouts.add(layout);
}

/** Кадры (rAF) стенда исполняются вручную — внутри act вызывающего. */
const frames = new Map<number, FrameRequestCallback>();
let frameHandle = 0;
Object.defineProperty(globalThis, 'requestAnimationFrame', {
  value: (callback: FrameRequestCallback): number => {
    frames.set(++frameHandle, callback);
    return frameHandle;
  },
  writable: true,
  configurable: true,
});
Object.defineProperty(globalThis, 'cancelAnimationFrame', {
  value: (handle: number): void => {
    frames.delete(handle);
  },
  writable: true,
  configurable: true,
});
export function runFrames(): void {
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback(0);
}
export function clearFrames(): void {
  frames.clear();
}

export class ResizeObserverStub {
  static readonly instances = new Set<ResizeObserverStub>();
  readonly targets = new Set<Element>();
  constructor(readonly callback: () => void) {
    ResizeObserverStub.instances.add(this);
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    this.targets.clear();
    ResizeObserverStub.instances.delete(this);
  }
}
Object.defineProperty(globalThis, 'ResizeObserver', {
  value: ResizeObserverStub,
  configurable: true,
});
/** Браузер пересчитал размеры после раскладки — внутри act вызывающего. */
export function emitResize(): void {
  for (const observer of [...ResizeObserverStub.instances]) observer.callback();
}

export class IntersectionObserverStub {
  static last: IntersectionObserverStub | null = null;
  private readonly targets = new Set<Element>();
  constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {
    IntersectionObserverStub.last = this;
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(): void {}
  disconnect(): void {}
  /** Сентинел пересёк границу зоны: true — вошёл в неё. */
  emit(isIntersecting: boolean): void {
    this.callback([...this.targets].map(() => ({ isIntersecting })));
  }
}
Object.defineProperty(globalThis, 'IntersectionObserver', {
  value: IntersectionObserverStub,
  configurable: true,
});
