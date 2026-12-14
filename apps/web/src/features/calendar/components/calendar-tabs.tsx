import { useNavigate } from '@tanstack/react-router';
import { useMemo, type ReactNode } from 'react';
import { ui } from '@nodus/contracts';

import { useCalendarCounters } from '../../../shared/api/calendar-counters.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { MobileTabPager } from '../../../shared/ui/entity-card/mobile-tab-pager.js';

/** Контейнер вкладок раздела «Календарь»: на мобильном рендерит свайп-вкладки со счётчиками (#1495). */
export function CalendarTabs({
  tab,
  renderPanel,
}: {
  tab: unknown;
  renderPanel: (id: string) => ReactNode;
}) {
  const mobile = useIsMobile();
  const navigate = useNavigate();
  const { data: counters } = useCalendarCounters();
  const active = tab === 'resources' || tab === 'access' ? tab : 'calendar';
  const tabs = useMemo(
    () => [
      { id: 'calendar', label: ui.calendar.tabs.calendar, unread: counters?.invitations },
      { id: 'resources', label: ui.calendar.tabs.resources, unread: counters?.requests },
      { id: 'access', label: ui.access.tab },
    ],
    [counters?.invitations, counters?.requests],
  );
  if (!mobile) return renderPanel(active);
  return (
    <MobileTabPager
      label={ui.nav.calendar}
      activeId={active}
      tabs={tabs}
      renderPanel={renderPanel}
      keepMounted={false}
      onTabChange={(id) =>
        void navigate({ to: '/calendar', search: id === 'calendar' ? {} : { tab: id } })
      }
    />
  );
}
