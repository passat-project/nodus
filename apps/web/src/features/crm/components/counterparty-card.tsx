import { Building2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../../shared/api-client.js';
import { isDomainMocked } from '../../../shared/api/api-mock-config.js';
import { useClientProjects } from '../../../shared/api/counterparty-relations.js';
import { useSplitWidth } from '../../../shared/ui/use-split-width.js';
import { ActionBarCompactProvider } from '../../../shared/ui/entity-card/action-bar-compact.js';
import { useCardActionBarWidth } from '../../../shared/ui/entity-card/use-action-bar-width.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { usePanelExpanded } from '../../../shared/lib/panel-expanded.js';
import { DRAWER_WIDTH_TRANSITION } from '../../../shared/ui/panel/drawer-motion.js';
import { useCounterpartyCard } from '../../../shared/counterparties/queries.js';
import { useCanManageCounterparties } from '../../../shared/counterparties/use-crm-permissions.js';
import { CounterpartyBottomBar } from './counterparty-bottom-bar.js';
import { CounterpartyContactsTab } from './counterparty-contacts-tab.js';
import { CounterpartyLettersTab, CounterpartyProjectsTab } from './counterparty-related.js';
import { CounterpartyRequisites } from './counterparty-requisites.js';
import { MobileCounterpartyCard } from './mobile-counterparty-card.js';

function CardSkeleton() {
  return (
    <div className="content-fade flex h-full flex-col gap-4 overflow-y-auto p-6">
      <Skeleton className="h-10 w-64" />
      <Skeleton className="h-4 w-96" />
      <Skeleton className="h-32 w-full max-w-2xl" />
    </div>
  );
}

/** Состояние «не найден / нет доступа»: архив не отдаётся только при
 *  выключенном модуле или устаревшей ссылке — вечного скелетона нет (Д2). */
function CardNotFound() {
  return (
    <div className="content-fade flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      <Building2 className="size-6 text-muted-foreground" strokeWidth={1.5} />
      <p className="text-sm font-medium text-foreground">{ui.counterparties.notFound}</p>
      <p className="max-w-sm text-xs text-muted-foreground">{ui.counterparties.notFoundHint}</p>
    </div>
  );
}

/** Состояние ошибки загрузки карточки (5xx / обрыв сети) с кнопкой «Повторить». */
function CardLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="content-fade flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <Building2 className="size-6 text-muted-foreground" strokeWidth={1.5} />
      <p className="text-sm font-medium text-foreground">{ui.common.loadError}</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        {ui.common.retry}
      </Button>
    </div>
  );
}

type CounterpartyTab = 'contacts' | 'letters' | 'projects';

/**
 * Карточка контрагента (стек, ADR-0009) — анатомия карточки письма/задачи
 * (вердикт владельца 25.10.2026): ЛЕВАЯ колонка — данные (шапка + реквизиты
 * реестром полей) и нижний бар h-16 с действиями СЛЕВА; ПРАВАЯ зона —
 * ВКЛАДКИ связей (эксперимент владельца 25.10.2026 перед вкладками карточки
 * письма): «Контакты» (сущность для создания — «Создать» в строке
 * инструментов), «Письма» и «Проекты» (обратные ссылки — только просмотр и
 * переход в карточку). Каждая вкладка — полноценный список с колонками на
 * shared-реестрах. Данных у справочника мало — правая зона забирает
 * основную ширину. Письма/проекты запрашиваются, только когда домен уже
 * отвечает (моки dev-контура) или счётчик связей не пуст — до #55/#52 в
 * живом контуре запроса к несуществующему API нет.
 * Состояния: загрузка, «не найден / нет доступа», архивная карточка
 * (read-only + «Вернуть из архива»).
 */
export function CounterpartyCard({ counterpartyId }: { counterpartyId: string }) {
  const isMobile = useIsMobile();
  const { data: card, isLoading, isError, error, refetch } = useCounterpartyCard(counterpartyId);
  const canManage = useCanManageCounterparties();
  const [tab, setTab] = useState<CounterpartyTab>('contacts');
  const [prevCounterpartyId, setPrevCounterpartyId] = useState(counterpartyId);

  // Сбрасываем активную вкладку при смене контрагента в стеке (W14-01).
  if (prevCounterpartyId !== counterpartyId) {
    setPrevCounterpartyId(counterpartyId);
    setTab('contacts');
  }
  const projectsQuery = useClientProjects(counterpartyId, {
    enabled: card !== undefined && (isDomainMocked('projects') || card.projectsCount > 0),
  });
  // Перегородка «данные | вкладки»: дефолт 50/50, ширина помнится (закон
  // выдвижных поверхностей — разделитель всегда тянется, вердикт 25.10.2026).
  const dataRef = useRef<HTMLDivElement>(null);
  const panelExpanded = usePanelExpanded();
  const {
    actionBarRef,
    requiredWidth: requiredActionW,
    minWidth,
    compact: actionBarCompact,
  } = useCardActionBarWidth({
    enabled: !isMobile,
    // Solver ширин карточки контрагента не используется: берём общий пол
    // панели под primary-кнопку и компактный режим бара (#1539).
    rowWidth: 0,
    userWidth: undefined,
  });
  const splitMin = Math.max(360, minWidth);
  const split = useSplitWidth(dataRef, {
    storeKey: 'nodus-card-counterparty-split-v1',
    min: splitMin,
    minAuto: requiredActionW ? Math.max(splitMin, requiredActionW) : undefined,
    minOther: 280,
  });

  if (isLoading) return <CardSkeleton />;
  if (!card) {
    const isNotFoundOrForbidden =
      error instanceof ApiError && (error.status === 404 || error.status === 403);
    if (isError && !isNotFoundOrForbidden) {
      return <CardLoadError onRetry={() => void refetch()} />;
    }
    return <CardNotFound />;
  }
  const archived = card.archivedAt !== null;
  const projects = projectsQuery.data?.items ?? [];

  const tabs: { id: CounterpartyTab; label: string; count: number }[] = [
    {
      id: 'contacts',
      label: ui.counterparties.tabContacts,
      count: card.contactPersons.filter((p) => p.archivedAt === null).length,
    },
    {
      id: 'letters',
      label: ui.counterparties.tabLetters,
      // Проекция сервера — точное число (список вкладки грузится страницами).
      count: card.lettersCount,
    },
    {
      id: 'projects',
      label: ui.counterparties.tabProjects,
      count: projectsQuery.data ? projects.length : card.projectsCount,
    },
  ];

  if (isMobile) {
    return (
      <MobileCounterpartyCard
        key={card.id}
        card={card}
        archived={archived}
        lettersEnabled={isDomainMocked('letters') || card.lettersCount > 0}
        projectsEnabled={isDomainMocked('projects') || card.projectsCount > 0}
        projectsCount={projectsQuery.data ? projects.length : card.projectsCount}
        bottomBar={
          canManage || archived ? (
            <CounterpartyBottomBar key={card.id} counterpartyId={card.id} archived={archived} />
          ) : undefined
        }
      />
    );
  }

  return (
    <div className="flex h-full min-w-0">
      <div
        ref={dataRef}
        style={split.style}
        className={cn(
          'relative flex h-full shrink-0 flex-col border-r border-border @container',
          !split.dragging && panelExpanded && DRAWER_WIDTH_TRANSITION,
        )}
      >
        <div className="content-fade min-h-0 flex-1 overflow-y-auto p-6">
          <div className="flex items-start gap-3">
            <span className="node-panel flex size-10 shrink-0 items-center justify-center">
              <Building2 className="size-4.5 text-muted-foreground" strokeWidth={1.5} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-foreground">{card.shortName}</h2>
                {archived ? (
                  <NodeChip tone="muted">{ui.counterparties.archivedBadge}</NodeChip>
                ) : null}
              </div>
              <div className="mt-0.5 text-sm text-muted-foreground">{card.fullName}</div>
            </div>
          </div>

          <CounterpartyRequisites card={card} />
        </div>

        {/* Нижний бар — только когда есть действия (или пояснение в
            архиве): пустая полоса у сотрудника без прав — мусор. */}
        {canManage || archived ? (
          <div
            ref={actionBarRef}
            className="flex h-16 min-w-0 shrink-0 items-center gap-2 overflow-hidden border-t border-border px-5"
          >
            <ActionBarCompactProvider compact={actionBarCompact}>
              <CounterpartyBottomBar key={card.id} counterpartyId={card.id} archived={archived} />
            </ActionBarCompactProvider>
          </div>
        ) : null}

        {/* Ручка перегородки: невидимый оверлей В ПЕРВЫХ 12PX ПРАВОЙ ЗОНЫ,
            не поверх скроллбара левой панели (#1366; канон карточки
            задачи/сотрудника — та же ручка, память своя). */}
        <div
          onPointerDown={split.onDividerDown}
          role="separator"
          aria-orientation="vertical"
          aria-label={ui.common.resizePanel}
          title={ui.common.resizePanel}
          className="group absolute top-0 left-full z-10 h-full w-3 cursor-col-resize"
        >
          <span className="absolute inset-y-0 left-0 w-px -translate-x-1/2 bg-port/60 opacity-0 transition-opacity group-hover:opacity-100" />
        </div>
      </div>

      <div className="flex h-full min-w-0 flex-1 flex-col">
        {/* Бар вкладок h-10 — тот же, что у карточек проекта/сотрудника. */}
        <div
          role="tablist"
          className="content-fade flex h-10 shrink-0 items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-border px-4"
        >
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                'flex h-10 shrink-0 items-center gap-2 rounded-none border-b-2 px-3 text-body-xs font-medium transition-colors',
                tab === t.id
                  ? 'border-port text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground/80',
              )}
            >
              {t.label}
              <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
                {t.count}
              </span>
            </button>
          ))}
        </div>

        <div className="content-fade min-h-0 flex-1 overflow-hidden">
          {tab === 'contacts' ? (
            <CounterpartyContactsTab
              key={card.id}
              counterpartyId={card.id}
              contacts={card.contactPersons}
              readOnly={archived}
            />
          ) : null}
          {tab === 'letters' ? (
            <CounterpartyLettersTab
              counterpartyId={counterpartyId}
              enabled={isDomainMocked('letters') || card.lettersCount > 0}
            />
          ) : null}
          {tab === 'projects' ? (
            <CounterpartyProjectsTab
              counterpartyId={counterpartyId}
              enabled={card !== undefined && (isDomainMocked('projects') || card.projectsCount > 0)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
