import { useEffect, useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';

/**
 * Закрыть оверлей при смене наблюдаемого значения (pathname раздела, #1544).
 * Выделено из хука подписки на роутер, чтобы тестировать детерминированно.
 */
export function useCloseWhenChanged(value: string, active: boolean, close: () => void): void {
  const prev = useRef(value);
  useEffect(() => {
    if (prev.current === value) return;
    prev.current = value;
    if (active) close();
  }, [value, active, close]);
}

/**
 * Закрыть глобальный оверлей при уходе из раздела (#1544): просмотрщик
 * вложений и медиа-лайтбокс смонтированы на уровне оболочки и переживают
 * навигацию — «висят поверх» чужих вкладок. Смена ПОДСЕКЦИИ оверлей не
 * трогает: поиск, стек карточек и выбор беседы живут на том же pathname
 * (правило одного окна, #857).
 */
export function useCloseOnSectionChange(active: boolean, close: () => void): void {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useCloseWhenChanged(pathname, active, close);
}
