import { useState, type ReactNode } from 'react';

import { MobileTabPager, type MobileTabItem } from './mobile-tab-pager.js';

/** Одна полоса вкладок карточки телефона (#1283) на базе бесшовного `MobileTabPager`. */
export function MobileCardTabs({
  label,
  tabs,
  initial,
  trailing,
  onActiveChange,
  renderPanel,
}: {
  label: string;
  tabs: readonly MobileTabItem[];
  initial?: string;
  /** Опциональные кнопки справа от полосы вкладок (например, инфо канала). */
  trailing?: ReactNode;
  /** Уведомить хост об изменении активной вкладки. */
  onActiveChange?: (tabId: string) => void;
  renderPanel: (tabId: string) => ReactNode;
}) {
  const [tab, setTab] = useState(initial ?? tabs[0]?.id ?? '');
  const active = tabs.some((t) => t.id === tab) ? tab : (tabs[0]?.id ?? '');

  return (
    <MobileTabPager
      label={label}
      tabs={tabs}
      activeId={active}
      onTabChange={(next) => {
        setTab(next);
        onActiveChange?.(next);
      }}
      trailing={trailing}
      renderPanel={renderPanel}
    />
  );
}
