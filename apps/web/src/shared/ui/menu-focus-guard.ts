import { useRef } from 'react';

/** Подмножество Radix-события «pointerdown снаружи»: кнопка и ctrl. */
type OutsidePointerDown = {
  detail?: { originalEvent?: { button?: number; ctrlKey?: boolean } };
};

/**
 * Гард возврата фокуса в Radix-меню (#599).
 *
 * Radix возвращает фокус на триггер после закрытия меню — по завершении
 * анимации закрытия (~150 мс). Если пользователь за это время успел кликнуть
 * в другое поле, возврат фокуса уводит его из инлайн-редактора: `blur`
 * фиксирует пустой черновик, и редактор исчезает (гонка «Способ поступления →
 * тема письма»). Хук запоминает, что указатель ушёл из меню, и отменяет
 * возврат фокуса — он остаётся там, куда его поставил пользователь.
 *
 * Использование: `const guard = useMenuFocusGuard();` → `onOpenChange` на корне
 * меню (сбрасывает отметку) и `contentProps` на контенте.
 */
export function useMenuFocusGuard() {
  const leftMenu = useRef(false);
  return {
    onOpenChange(open: boolean) {
      if (open) leftMenu.current = false;
    },
    contentProps: {
      onPointerDownOutside: (event: OutsidePointerDown) => {
        const original = event.detail?.originalEvent;
        // Правый и ctrl-клик снаружи Radix и сам не возвращает фокус на
        // триггер, а его внутренний onCloseAutoFocus сбрасывает отметку
        // «взаимодействовали снаружи». Перехватывать их нельзя: пропуск
        // внутреннего обработчика оставит отметку висеть до следующего
        // закрытия и отнимет фокус там, где он должен вернуться.
        if (original?.button === 2 || (original?.button === 0 && original.ctrlKey)) return;
        leftMenu.current = true;
      },
      onCloseAutoFocus: (event: Event) => {
        if (leftMenu.current) {
          event.preventDefault();
          return;
        }
        // После выбора пункта меню (`onSelect`) анимация закрытия длится ~150 мс:
        // если пользователь уже перевёл фокус на другой интерактивный элемент
        // (например, инлайн-редактор темы письма), не возвращаем фокус на триггер (#599, #1622).
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        if (
          active instanceof HTMLElement &&
          active !== document.body &&
          active !== document.documentElement &&
          !active.closest('[role="menu"]')
        ) {
          event.preventDefault();
        }
      },
    },
  };
}
