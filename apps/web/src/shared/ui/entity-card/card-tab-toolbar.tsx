import type { ReactNode } from 'react';

/**
 * Шапка вкладки-списка карточки (#736): на десктопе — тот же слой, что у
 * главных окон модулей (`h-14`, `px-6`, `gap-3`); на мобильном (`< md`, #1283)
 * разрешён перенос строки поиска на вторую строку (`min-h-14 py-2 px-3`).
 */
export function CardTabToolbar({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-14 shrink-0 items-center gap-2 px-3 py-2 md:h-14 md:gap-3 md:px-6 md:py-0">
      {children}
    </div>
  );
}
