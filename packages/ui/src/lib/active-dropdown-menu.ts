/**
 * Координатор единственного открытого выпадающего меню верхнего уровня:
 * внутри слайдер-карточек с `pointer-events-auto` соседний триггер остаётся
 * кликабельным, поэтому открытие нового меню мгновенно закрывает предыдущее
 * без стопки попапов. Вынесено из `dropdown-menu.tsx` по правилу I5 (≤ 300 строк).
 */
let activeMenu: { id: symbol; close: () => void } | null = null;

/** Синхронизирует глобальный слот открытого меню верхнего уровня. */
export function syncActiveDropdownMenu(id: symbol, isOpen: boolean, close: () => void): void {
  if (isOpen) {
    if (activeMenu && activeMenu.id !== id) activeMenu.close();
    activeMenu = { id, close };
  } else if (activeMenu?.id === id) {
    activeMenu = null;
  }
}

/** Закрывает чужое открытое меню, если оно отлично от `id`. */
export function closeOtherDropdownMenu(id: symbol): void {
  if (activeMenu && activeMenu.id !== id) activeMenu.close();
}
