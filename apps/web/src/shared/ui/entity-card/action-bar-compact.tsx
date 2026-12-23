import { createContext, useContext, type ReactNode } from 'react';

/**
 * Компактный режим нижнего бара левой панели карточки (#1539): при сужении,
 * когда полные подписи перестают помещаться, вторичные кнопки и таймер
 * сворачиваются в иконки с подсказками. Primary-кнопка остаётся полной
 * всегда. Контекст локальный: вне баров карточек (`ProcessButtonSlot` в
 * диалогах/мобильной ветке) поведение прежнее.
 */
const ActionBarCompactContext = createContext(false);

export function ActionBarCompactProvider({
  compact,
  children,
}: {
  compact: boolean;
  children: ReactNode;
}) {
  return (
    <ActionBarCompactContext.Provider value={compact}>{children}</ActionBarCompactContext.Provider>
  );
}

export function useActionBarCompact(): boolean {
  return useContext(ActionBarCompactContext);
}
