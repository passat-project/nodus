import { useState, type ReactNode } from 'react';
import { Building2 } from 'lucide-react';
import { ui, type CounterpartyCard as CounterpartyCardData } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { CounterpartyContactsTab } from './counterparty-contacts-tab.js';
import { CounterpartyLettersTab, CounterpartyProjectsTab } from './counterparty-related.js';
import { CounterpartyRequisites } from './counterparty-requisites.js';

type MobileCounterpartyTab = 'requisites' | 'contacts' | 'letters' | 'projects';

export interface MobileCounterpartyCardProps {
  /** Загруженные данные карточки контрагента. */
  card: CounterpartyCardData;
  /** Признак архивного контрагента. */
  archived: boolean;
  /** Включена ли загрузка писем. */
  lettersEnabled: boolean;
  /** Включена ли загрузка проектов. */
  projectsEnabled: boolean;
  /** Число проектов для бейджа вкладки. */
  projectsCount: number;
  /** Слот нижней панели действий (если есть права или архив). */
  bottomBar?: ReactNode;
}

/**
 * Одноколоночная мобильная карточка контрагента (`< 768px`, #1283):
 * единая полоса вкладок (`Реквизиты · Контакты · Письма · Проекты`) на 100% ширины.
 */
export function MobileCounterpartyCard({
  card,
  archived,
  lettersEnabled,
  projectsEnabled,
  projectsCount,
  bottomBar,
}: MobileCounterpartyCardProps) {
  const [tab, setTab] = useState<MobileCounterpartyTab>('requisites');
  const activeContactsCount = card.contactPersons.filter((p) => p.archivedAt === null).length;

  const tabs: { id: MobileCounterpartyTab; label: string; count?: number }[] = [
    { id: 'requisites', label: ui.mobile.card.counterpartyTabRequisites },
    { id: 'contacts', label: ui.mobile.card.counterpartyTabContacts, count: activeContactsCount },
    { id: 'letters', label: ui.mobile.card.counterpartyTabLetters, count: card.lettersCount },
    { id: 'projects', label: ui.mobile.card.counterpartyTabProjects, count: projectsCount },
  ];

  return (
    <div className="flex h-full min-w-0 flex-col bg-card">
      <div
        role="tablist"
        aria-label={card.shortName}
        data-no-scrollbar
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-card px-2"
      >
        {tabs.map((item) => {
          const selected = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setTab(item.id)}
              className={cn(
                'flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-sm font-medium whitespace-nowrap transition-colors',
                selected
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              <span>{item.label}</span>
              {item.count !== undefined ? (
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === 'requisites' ? (
          <div className="flex h-full flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <div className="flex items-start gap-3">
                <span className="node-panel flex size-10 shrink-0 items-center justify-center">
                  <Building2 className="size-4.5 text-muted-foreground" strokeWidth={1.5} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-foreground">{card.shortName}</h2>
                    {archived ? (
                      <NodeChip tone="muted">{ui.counterparties.archivedBadge}</NodeChip>
                    ) : null}
                  </div>
                  <div className="mt-0.5 text-sm text-muted-foreground">{card.fullName}</div>
                </div>
              </div>
              <CounterpartyRequisites card={card} />
            </div>
            {bottomBar ? (
              <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-t border-border px-3 py-2 pb-[max(env(safe-area-inset-bottom,0px),0.5rem)]">
                {bottomBar}
              </div>
            ) : null}
          </div>
        ) : null}

        {tab === 'contacts' ? (
          <CounterpartyContactsTab
            counterpartyId={card.id}
            contacts={card.contactPersons}
            readOnly={archived}
          />
        ) : null}

        {tab === 'letters' ? (
          <CounterpartyLettersTab counterpartyId={card.id} enabled={lettersEnabled} />
        ) : null}

        {tab === 'projects' ? (
          <CounterpartyProjectsTab counterpartyId={card.id} enabled={projectsEnabled} />
        ) : null}
      </div>
    </div>
  );
}
