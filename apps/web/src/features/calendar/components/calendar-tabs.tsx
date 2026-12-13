import { useNavigate } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { ui } from '@nodus/contracts';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { MobileTabPager } from '../../../shared/ui/entity-card/mobile-tab-pager.js';

const tabs = [
  { id: 'calendar', label: ui.calendar.tabs.calendar },
  { id: 'resources', label: ui.calendar.tabs.resources },
  { id: 'access', label: ui.access.tab },
];

export function CalendarTabs({
  tab,
  renderPanel,
}: {
  tab: unknown;
  renderPanel: (id: string) => ReactNode;
}) {
  const mobile = useIsMobile();
  const navigate = useNavigate();
  const active = tab === 'resources' || tab === 'access' ? tab : 'calendar';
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
