/**
 * Открытый popper-слой Radix (меню/поповер/селект) — владелец фокуса и Esc
 * (#71, канон «один Escape = один слой»): пока он реально открыт, слои под
 * ним клавишу не обрабатывают.
 *
 * Механика ловушки #1021: обёртка Radix (`data-radix-popper-content-wrapper`)
 * живёт в DOM ДО КОНЦА exit-анимации содержимого (`data-state="closed"` в
 * этот период; подтверждено radix-ui/primitives, паттерн Shipfox
 * `[data-radix-popper-content-wrapper]:has(> [data-state="closed"])`), а
 * тултипы используют ту же обёртку, сами на Esc не реагируют и слоем не
 * являются. Слепой запрос «есть ли обёртка» поэтому глотал Esc сразу после
 * закрытого меню и при наведённом тултипе — карточки «иногда не закрывались».
 * Гейт — только РЕАЛЬНО открытое не-тултипное содержимое (прямой ребёнок
 * обёртки с data-state="open").
 */
/** Проверяет, лежит ли DOM-узел внутри скрытой или инертной фоновой вкладки (#1992). */
export function isInHiddenTab(el: Element | null): boolean {
  return el?.closest('[data-tab-hidden="true"], [inert]') !== null && el !== null;
}

/**
 * Возвращает открытые диалоги/слои по `selector`, отсекая узлы скрытых вкладок
 * (`[data-tab-hidden="true"]`, `[inert]`), чтобы открытый файл или диалог в фоновой
 * вкладке не блокировал `Escape`/хоткеи в активной вкладке (#1992).
 */
export function queryVisibleDialogs(selector = '[role="dialog"]'): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => !isInHiddenTab(el),
  );
}

export function hasOpenPopperLayer(): boolean {
  const open = document.querySelectorAll(
    '[data-radix-popper-content-wrapper] > [data-state="open"]',
  );
  for (const el of open) {
    if (isInHiddenTab(el)) continue;
    if (el.getAttribute('role') !== 'tooltip') return true;
  }
  return false;
}

/**
 * События `Escape`, которые редактор Tiptap/ProseMirror не обрабатывал сам, но
 * которым `prosemirror-view` (`captureKeyDown` для `keyCode === 27`) принудительно
 * выставит `preventDefault()` (#1311). Позволяет `SliderPanel`, `VaultWindow` и
 * `AttachmentViewer` отличать паразитный `preventDefault` ProseMirror от реального
 * потребления клавиши внутренним слоем (меню, ответ, правка, тред).
 */
const passthroughEscapes = new WeakSet<KeyboardEvent>();

/** Помечает `Escape` как необработанный редактором (разрешён к пробросу вверх). */
export function markEscapePassthrough(event: KeyboardEvent): void {
  passthroughEscapes.add(event);
}

/** Снимает метку проброса, когда промежуточный слой реально потребил `Escape`. */
export function consumeEscape(event: KeyboardEvent): void {
  passthroughEscapes.delete(event);
}

/** Возвращает `true`, если `defaultPrevented` на `Escape` выставил только ProseMirror. */
export function isEscapePassthrough(event: KeyboardEvent): boolean {
  return passthroughEscapes.has(event);
}
