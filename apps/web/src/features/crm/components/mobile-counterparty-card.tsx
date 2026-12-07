import { useState, type ReactNode } from 'react';
import { Building2 } from 'lucide-react';
import { ui, type CounterpartyCard as CounterpartyCardData } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';

import {
  MobileTabPager,
  type MobileTabItem,
} from '../../../shared/ui/entity-card/mobile-tab-pager.js';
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
 * единая полоса вкладок (`Реквизиты · Контакты · Письма · Проекты`) на базе `MobileTabPager`.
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
  const [prevCardId, setPrevCardId] = useState(card.id);
  if (prevCardId !== card.id) {
    setPrevCardId(card.id);
    setTab('requisites');
  }

  const activeContactsCount = card.contactPersons.filter((p) => p.archivedAt === null).length;

  const tabs: MobileTabItem[] = [
    { id: 'requisites', label: ui.mobile.card.counterpartyTabRequisites },
    { id: 'contacts', label: ui.mobile.card.counterpartyTabContacts, count: activeContactsCount },
    { id: 'letters', label: ui.mobile.card.counterpartyTabLetters, count: card.lettersCount },
    { id: 'projects', label: ui.mobile.card.counterpartyTabProjects, count: projectsCount },
  ];

  const renderPanel = (tabId: string) => {
    if (tabId === 'requisites') {
      return (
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
            <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-t border-border px-3 py-2">
              {bottomBar}
            </div>
          ) : null}
        </div>
      );
    }
    if (tabId === 'contacts') {
      return (
        <CounterpartyContactsTab
          counterpartyId={card.id}
          contacts={card.contactPersons}
          readOnly={archived}
        />
      );
    }
    if (tabId === 'letters') {
      return <CounterpartyLettersTab counterpartyId={card.id} enabled={lettersEnabled} />;
    }
    return <CounterpartyProjectsTab counterpartyId={card.id} enabled={projectsEnabled} />;
  };

  return (
    <MobileTabPager
      label={card.shortName}
      tabs={tabs}
      activeId={tab}
      onTabChange={(next) => setTab(next as MobileCounterpartyTab)}
      renderPanel={renderPanel}
    />
  );
}
