import type { ReactNode } from 'react';

import { useIsMobile } from '../../lib/use-mobile.js';

/**
 * Шапка вкладки-списка карточки (#736): на десктопе — тот же слой, что у
 * главных окон модулей (`h-14`, `px-6`, `gap-3`); на мобильном (`< 768px`, #1283)
 * без лишних внешних отступов — геометрию контролирует сам `MobileListToolbar`.
 */
export function CardTabToolbar({ children }: { children: ReactNode }) {
  const isMobile = useIsMobile();
  if (isMobile) {
    return <div className="shrink-0">{children}</div>;
  }
  return <div className="flex h-14 shrink-0 items-center gap-3 px-6">{children}</div>;
}
