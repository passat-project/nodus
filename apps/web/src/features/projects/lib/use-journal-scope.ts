import { useState } from 'react';

const SCOPE_KEY = 'nodus-projects-scope-v1';

/** «Все / Мои» журнала проектов: «Все» — весь видимый срез (открытые + секретные
 *  моего участия), «Мои» — только моё участие; выбор сохраняется в `localStorage`. */
export function useJournalScope(): ['all' | 'mine', (scope: 'all' | 'mine') => void] {
  const [scope, setScope] = useState<'all' | 'mine'>(() =>
    localStorage.getItem(SCOPE_KEY) === 'mine' ? 'mine' : 'all',
  );
  return [
    scope,
    (next) => {
      localStorage.setItem(SCOPE_KEY, next);
      setScope(next);
    },
  ];
}
