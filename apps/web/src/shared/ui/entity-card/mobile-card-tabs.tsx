import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { revealTab } from '../../lib/reveal-tab.js';

/** Одна полоса вкладок карточки телефона (#1283): без областей, «+» и перетаскивания. */
export function MobileCardTabs({
  label,
  tabs,
  initial,
  renderPanel,
}: {
  label: string;
  tabs: readonly { id: string; label: string }[];
  initial?: string;
  renderPanel: (tabId: string) => ReactNode;
}) {
  const [tab, setTab] = useState(initial ?? tabs[0]?.id ?? '');
  const active = tabs.some((t) => t.id === tab) ? tab : (tabs[0]?.id ?? '');
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    revealTab(stripRef.current?.querySelector('[aria-selected=true]'));
  }, [active]);
  return (
    <div className="flex h-full min-w-0 flex-col bg-card">
      <div
        ref={stripRef}
        role="tablist"
        aria-label={label}
        data-no-scrollbar
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-card px-2"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={active === t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              'flex h-12 max-w-56 shrink-0 items-center truncate border-b-2 px-3 text-[15px] font-medium whitespace-nowrap transition-colors',
              active === t.id
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {renderPanel(active)}
      </div>
    </div>
  );
}
