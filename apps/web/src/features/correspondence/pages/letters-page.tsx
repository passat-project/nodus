import { useNavigate, useSearch } from '@tanstack/react-router';
import { Permission, ui, type LetterBox } from '@nodus/contracts';

import { ModuleAccessMatrix } from '../../../shared/access/module-access-matrix.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { DesktopOnlyPlaceholder } from '../../../shared/ui/desktop-only-placeholder.js';
import { LettersTable } from '../components/letters-table.js';
import { MobileLettersPager } from '../components/mobile-letters-pager.js';
import { resolveLettersTab } from '../lib/letters-tab.js';

const noPermissions: readonly string[] = [];

/**
 * Корреспонденция (#55, ADR-0027) — вкладки топбара `/letters?tab=…`:
 * «Новые» — очередь канцелярии списком с карточкой-формой (редизайн #56,
 * право `correspondence.register`), «Входящие» / «Исходящие» — журналы
 * зарегистрированных, «Права доступа» — матрица раздела. Вкладку решает
 * `resolveLettersTab` — та же функция подсвечивает её в топбаре.
 * На десктопе вкладки смонтированы по ключу; на телефоне — единый бесшовный
 * `MobileLettersPager` со свайпами Новые ↔ Входящие ↔ Исходящие (#1283).
 */
export function LettersPage() {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { tab?: unknown };
  const permissions = useAuthStore((s) => s.user?.permissions) ?? noPermissions;
  const tab = resolveLettersTab(search, permissions);
  if (tab === 'access') {
    if (isMobile) return <DesktopOnlyPlaceholder sectionTitle={ui.access.tab} />;
    return <ModuleAccessMatrix module="correspondence" />;
  }
  if (isMobile) {
    const canRegister = permissions.includes(Permission.CORRESPONDENCE_REGISTER);
    const defaultBox: LetterBox = canRegister ? 'new' : 'incoming';
    return (
      <MobileLettersPager
        activeBox={tab}
        canRegister={canRegister}
        onBoxChange={(nextBox) =>
          void navigate({
            to: '/letters',
            search: (prev) => ({
              ...prev,
              tab: nextBox === defaultBox ? undefined : nextBox,
            }),
            replace: true,
          })
        }
      />
    );
  }
  return <LettersTable key={tab} box={tab} />;
}
