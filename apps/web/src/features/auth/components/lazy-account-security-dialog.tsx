import { lazy, Suspense } from 'react';

/** Ленивая загрузка окна «Безопасность» — не раздувает стартовый бандл SPA (#2060). */
const AccountSecurityDialog = lazy(() =>
  import('./account-security-dialog.js').then((module) => ({
    default: module.AccountSecurityDialog,
  })),
);

/**
 * Общая точка рендера ленивого диалога «Безопасность» для десктопного меню
 * профиля и мобильного меню (#2060): не монтирует чанк, пока окно закрыто.
 */
export function LazyAccountSecurityDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <AccountSecurityDialog open={open} onOpenChange={onOpenChange} />
    </Suspense>
  );
}
