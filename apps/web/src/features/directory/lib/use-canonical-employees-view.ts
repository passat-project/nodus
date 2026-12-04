import { useEffect } from 'react';
import { useNavigate } from '@tanstack/react-router';

import { canonicalEmployeesView } from './employees-tab.js';

/**
 * Нормализация неизвестных query-параметров `view` в разделе «Компания» (#1239):
 * если `view` не равен `structure` (например, `absences` при выключенном флаге
 * или произвольный параметр), параметр и хвосты графика отсутствий снимаются
 * заменой URL, а остальные параметры (`cards`) сохраняются.
 */
export function useCanonicalEmployeesView(rawView: string | undefined): void {
  const navigate = useNavigate();

  useEffect(() => {
    const canonical = canonicalEmployeesView(rawView);
    if (canonical === null) return;
    void navigate({
      to: '/company',
      replace: true,
      search: (prev) => {
        const next = { ...prev };
        delete next.view;
        // При снятии недоступной вкладки «Отсутствия» чистим и её URL-параметры.
        delete next.scale;
        delete next.date;
        delete next.plan;
        return next;
      },
    });
  }, [rawView, navigate]);
}
