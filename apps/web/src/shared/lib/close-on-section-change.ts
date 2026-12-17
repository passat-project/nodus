import { useEffect, useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';

/**
 * Выделяет раздел верхнего уровня из pathname (#1544): смена беседы (`/chat/$id`),
 * отчёта (`/reports/*`) или страницы Базы знаний (`/company/kb/*`) остаётся в том же
 * разделе; переход между «Сотрудниками» (`/company`) и БЗ (`/company/kb`) или между
 * разделами левой рейки меняет раздел.
 */
export function sectionFromPathname(pathname: string): string {
  const clean = pathname.split('?')[0]?.split('#')[0] ?? '/';
  const segments = clean.split('/').filter(Boolean);
  if (segments.length === 0) return '/';
  if (segments[0] === 'company' && segments[1] === 'kb') return '/company/kb';
  return `/${segments[0]}`;
}

/**
 * Закрыть оверлей при смене наблюдаемого значения (раздела портала, #1544).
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
 * навигацию — «висят поверх» чужих вкладок. Смена подсекции (поиск,
 * стек карточек, выбор беседы `/chat/$id`, страницы `/company/kb/*` или
 * вкладки `/reports/*`) остаётся в том же разделе и оверлей не трогает
 * (правило одного окна, #857).
 */
export function useCloseOnSectionChange(active: boolean, close: () => void): void {
  const section = useRouterState({ select: (s) => sectionFromPathname(s.location.pathname) });
  useCloseWhenChanged(section, active, close);
}
