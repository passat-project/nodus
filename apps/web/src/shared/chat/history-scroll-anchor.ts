/**
 * Якорь позиции чтения при преппенде истории (#1125): СТРОКА, а не высота.
 *
 * До запроса снимается ВЕРХНЯЯ строка ленты (`[data-message-id]`) и её
 * положение в КООРДИНАТАХ КОНТЕНТА (не экрана). После вставки страницы
 * layout-эффект докручивает scrollTop ровно на сдвиг этой строки — а её сдвиг
 * и есть высота вставленной страницы, ни пикселем больше. Сдвиг относительный:
 * докрутка читателя за время полёта (инерция колеса, трекпада) сохраняется.
 *
 * Почему верхняя строка, а не первая видимая: между верхом контента и вьюпортом
 * за время полёта может вырасти чужое — доехавшая картинка в старом сообщении,
 * — и первая видимая строка уедет на этот рост. Его уже погасила браузерная
 * компенсация прокрутки (CSS Scroll Anchoring); наша посчитала бы его второй
 * раз — прыжок. Рост НИЖЕ вьюпорта (новое сообщение в хвосте) не попадает ни в
 * ту, ни в другую. Прежняя компенсация «позиция на момент запроса + прирост
 * всей высоты» собирала всё сразу и отматывала инерцию назад, а на нуле
 * прокрутки не работала вовсе.
 *
 * Почему с браузерной компенсацией нет двойного сдвига: Chromium применяет
 * свою корректировку только в жизненном цикле кадра ПОСЛЕ layout и лишь при
 * цели фазы выше LayoutClean (`LocalFrameView::UpdateLifecyclePhasesInternal`
 * → `PerformScrollAnchoringAdjustments`,
 * third_party/blink/renderer/core/frame/local_frame_view.cc) и считает её
 * ОТНОСИТЕЛЬНО сохранённого положения якоря (`ScrollAnchor::ComputeAdjustment`,
 * core/layout/scroll_anchor.cc); явная прокрутка скрипта этот якорь сбрасывает.
 * Принудительный layout от чтения геометрии в layout-эффекте корректировку не
 * применяет: скрипт видит сырой сдвиг и гасит его первым. На нуле прокрутки
 * браузерная корректировка подавлена вовсе (W3C CSS Scroll Anchoring 1,
 * suppression triggers; Chromium `ScrollAnchor::NotifyBeforeLayout`) — там
 * работает только эта.
 */

export interface HistoryAnchor {
  /** id сообщения-якоря: элемент переживает пересборку серий (перезапрос по id). */
  messageId: string;
  element: Element;
  /** Верх строки от начала контента вьюпорта в момент съёма (px). */
  contentTop: number;
}

/** Строки ленты — `MessageRow` (беседа, пост канала, тред, «Избранное»). */
const ROW_SELECTOR = '[data-message-id]';

/** Расхождение меньше пикселя — шум субпиксельного округления, не трогаем. */
const DISPLACEMENT_EPSILON_PX = 0.5;

function contentTopOf(viewport: HTMLElement, element: Element): number {
  return (
    element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop
  );
}

/**
 * Снять якорь: верхняя строка ленты (первая в порядке контента). null — строк
 * нет: компенсировать не на чем.
 */
export function captureHistoryAnchor(viewport: HTMLElement): HistoryAnchor | null {
  const element = viewport.querySelector(ROW_SELECTOR);
  const messageId = element?.getAttribute('data-message-id');
  if (!element || !messageId) return null;
  return { messageId, element, contentTop: contentTopOf(viewport, element) };
}

/** Строка-якорь после коммита: прежний элемент либо его пересозданная копия. */
function anchorRow(viewport: HTMLElement, anchor: HistoryAnchor): Element | null {
  if (anchor.element.isConnected) return anchor.element;
  // Серии пересобрались (страница слилась с первой серией) — React перевставил
  // узлы; та же строка ищется по id.
  for (const element of viewport.querySelectorAll(ROW_SELECTOR)) {
    if (element.getAttribute('data-message-id') === anchor.messageId) return element;
  }
  return null;
}

/**
 * Вернуть строку-якорь на её место: scrollTop сдвигается на сдвиг строки в
 * координатах контента. false — строка ушла из ленты, якорь мёртв (ленту не
 * трогаем); true — строка на месте.
 */
export function restoreHistoryAnchor(viewport: HTMLElement, anchor: HistoryAnchor): boolean {
  const element = anchorRow(viewport, anchor);
  if (!element) return false;
  const displacement = contentTopOf(viewport, element) - anchor.contentTop;
  if (Math.abs(displacement) > DISPLACEMENT_EPSILON_PX) viewport.scrollTop += displacement;
  return true;
}
