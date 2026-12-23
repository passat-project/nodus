import * as React from 'react';

/** Контекст активности контейнера-хоста всплывающих слоёв (например, `SidePanel`). */
const OverlayScopeContext = React.createContext<boolean>(true);

/**
 * Область видимости всплывающих слоёв (`Popover`, `Select`, `DropdownMenu`,
 * `Tooltip`, `HoverCard`). Когда `active` становится `false` (например, сворачивается `SidePanel`, чьё
 * содержимое остаётся смонтированным в DOM ради плавной анимации ширины), все
 * порталы внутри области мгновенно закрываются и не остаются висеть поверх экрана (#1380, #1544).
 */
export function OverlayScope({ active, children }: { active: boolean; children: React.ReactNode }) {
  return React.createElement(OverlayScopeContext.Provider, { value: active }, children);
}

/** Возвращает `false`, если ближайший `OverlayScope` свернут/закрыт. */
export function useOverlayScopeActive(): boolean {
  return React.useContext(OverlayScopeContext);
}

/**
 * Управляет открытым состоянием примитива Radix (`Popover`, `Select`) с учётом
 * активности родительского `OverlayScope`. Работает одинаково для контролируемых
 * и неконтролируемых компонентов: при `active === false` немедленно закрывает
 * портал и уведомляет родителя через `onOpenChange(false)`.
 */
export function useScopedOverlayOpen({
  open,
  defaultOpen,
  onOpenChange,
}: {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (next: boolean) => void;
}) {
  const scopeActive = useOverlayScopeActive();
  const isControlled = open !== undefined;
  const [internalOpen, setInternalOpen] = React.useState(defaultOpen ?? false);
  const currentOpen = isControlled ? open : internalOpen;
  const effectiveOpen = scopeActive ? currentOpen : false;
  const onOpenChangeRef = React.useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  React.useEffect(() => {
    if (scopeActive || !currentOpen) return;
    if (!isControlled) setInternalOpen(false);
    onOpenChangeRef.current?.(false);
  }, [scopeActive, currentOpen, isControlled]);

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (next && !scopeActive) return;
      if (!isControlled) setInternalOpen(next);
      onOpenChangeRef.current?.(next);
    },
    [scopeActive, isControlled],
  );

  return {
    open: effectiveOpen,
    onOpenChange: handleOpenChange,
    scopeActive,
  };
}
