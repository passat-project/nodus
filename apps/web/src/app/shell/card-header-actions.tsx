import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Слот действий сущности рядом с названием в шапке карточки (#735, #1199):
 * SliderPanel рендерит контейнер сразу за заголовком слева (например, кнопки
 * редактирования и меню проекта), карточка переносит туда свои кнопки порталом.
 * Правый угол шапки всегда принадлежит единой глобальной группе утилит.
 */
export const CardHeaderActionsContext = createContext<HTMLElement | null>(null);

export function CardHeaderActionsPortal({ children }: { children: ReactNode }) {
  const target = useContext(CardHeaderActionsContext);
  return target ? createPortal(children, target) : null;
}
