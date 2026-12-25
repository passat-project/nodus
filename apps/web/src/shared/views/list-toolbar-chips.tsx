import { X } from 'lucide-react';
import { BUILTIN_TASK_RECENT_14D_ID, filtersStrings, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import { filterValueLabel, type FilterFieldDef } from './list-filters.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset, ListToolbarState } from './use-list-toolbar.js';

/** Именованный чип активного сохранённого фильтра или встроенного пресета. */
export interface NamedFilterChip {
  /** Отображаемое название применённого фильтра (напр. «Работающие», «С уволенными»). */
  label: string;
  /** Полная подсказка с условиями для `title`. */
  title: string;
  /** Сложное дерево (И/ИЛИ) — клик по чипу открывает расширенный конструктор. */
  isComplex: boolean;
  /** Если задано — крестик снимает только это поле (напр. `closedSlice`), не затирая скрытый тип и extBridge. */
  resetFieldId?: string;
}

/** Единичный чип ручного условия фильтра (`Поле: Значение`). */
export interface ConditionFilterChip {
  id: string;
  label: string;
  text: string;
}

/** Итоговая раскладка чипов в строке поиска `ListToolbar`. */
export interface ResolvedToolbarChips {
  /** Один чип названия применённого фильтра/пресета вместо набора условий. */
  named: NamedFilterChip | null;
  /** Безымянное сложное дерево (`Расширенный фильтр`) без привязки к сохранённому виду. */
  complexAnonymous: boolean;
  /** Видимые чипы отдельных условий (пусто, если показан `named` или `complexAnonymous`). */
  conditions: ConditionFilterChip[];
  /** Скрытые в счётчик `+N` условия, чтобы строка поиска не превращалась в длинную ленту. */
  overflow: ConditionFilterChip[];
}

/**
 * Вычисляет компактные чипы активных фильтров для строки поиска (`ListToolbar`,
 * `MobileListToolbar`, `MobileJournalTools`, #1873):
 * - если применён сохранённый фильтр или встроенный пресет (с условиями) —
 *   показываем ОДИН чип с его названием вместо «колбасы» условий;
 * - если условия набраны вручную — показываем до `maxConditionChips` чипов,
 *   а при переполнении оставляем первый чип и счётчик `+N` с полным списком в `title`.
 */
export function resolveToolbarChips<T>(params: {
  toolbar: Pick<ListToolbarState, 'filters'> & {
    activePresetId?: string | null;
    presets?: readonly FilterPreset[];
  };
  activeDefs: readonly FilterFieldDef<T>[];
  builtinPresets?: readonly FilterPreset[];
  workspace?: Pick<
    FilterWorkspaceState,
    'activeViewId' | 'activeBuiltinId' | 'views' | 'hasComplexTree' | 'actorLabels'
  >;
  /** Максимум ручных чипов до схлопывания в `+N` (по умолчанию без схлопывания — для мобильного скролла). */
  maxConditionChips?: number;
}): ResolvedToolbarChips {
  const { toolbar, activeDefs, builtinPresets = [], workspace, maxConditionChips } = params;

  const allConditions: ConditionFilterChip[] = activeDefs.map((def) => {
    const rawVal = toolbar.filters[def.id];
    const text =
      def.id === CLOSED_SLICE_FIELD_ID && rawVal === '14'
        ? filtersStrings.panel.builtinRecent14dChip
        : `${def.label}: ${filterValueLabel(def, rawVal, workspace?.actorLabels)}`;
    return { id: def.id, label: def.label, text };
  });

  // 1. Сохранённый фильтр (личный или корпоративный): всегда показываем его название одним чипом.
  if (workspace?.activeViewId) {
    const view = workspace.views.find((v) => v.id === workspace.activeViewId);
    if (view) {
      const details = allConditions.map((c) => c.text).join(', ');
      return {
        named: {
          label: view.name,
          title: details ? `${view.name} (${details})` : view.name,
          isComplex: workspace.hasComplexTree,
        },
        complexAnonymous: false,
        conditions: [],
        overflow: [],
      };
    }
  }

  // 2. Встроенный пресет портала (напр. «Работающие», «С уволенными», «Открытые и завершённые за 14 дн.»).
  if (workspace?.activeBuiltinId) {
    if (workspace.activeBuiltinId === BUILTIN_TASK_RECENT_14D_ID) {
      const onlyClosedSlice =
        allConditions.length === 1 && allConditions[0]?.id === CLOSED_SLICE_FIELD_ID;
      if (onlyClosedSlice) {
        return {
          named: {
            label: filtersStrings.panel.builtinRecent14d,
            title: filtersStrings.panel.builtinRecent14d,
            isComplex: false,
            resetFieldId: CLOSED_SLICE_FIELD_ID,
          },
          complexAnonymous: false,
          conditions: [],
          overflow: [],
        };
      }
    } else {
      const preset = builtinPresets.find((p) => p.id === workspace.activeBuiltinId);
      // Пресет-сброс с пустым `state` (напр. «Все сотрудники») чип не создаёт.
      if (preset && Object.keys(preset.state).length > 0) {
        const details = allConditions.map((c) => c.text).join(', ');
        return {
          named: {
            label: preset.name,
            title: details ? `${preset.name} (${details})` : preset.name,
            isComplex: false,
          },
          complexAnonymous: false,
          conditions: [],
          overflow: [],
        };
      }
    }
  }

  // 2б. Локальный пресет `useListToolbar` (экраны без `workspace`: вкладки-списки, контрагенты).
  if (!workspace && toolbar.activePresetId) {
    const localPreset =
      builtinPresets.find((p) => p.id === toolbar.activePresetId) ??
      toolbar.presets?.find((p) => p.id === toolbar.activePresetId);
    if (localPreset && Object.keys(localPreset.state).length > 0) {
      const details = allConditions.map((c) => c.text).join(', ');
      return {
        named: {
          label: localPreset.name,
          title: details ? `${localPreset.name} (${details})` : localPreset.name,
          isComplex: false,
        },
        complexAnonymous: false,
        conditions: [],
        overflow: [],
      };
    }
  }

  // 3. Безымянное сложное дерево (И/ИЛИ) без сохранённого вида.
  if (workspace?.hasComplexTree) {
    return { named: null, complexAnonymous: true, conditions: [], overflow: [] };
  }

  // 4. Ручные условия: при превышении лимита оставляем первый чип + компактный `+N`.
  if (maxConditionChips !== undefined && allConditions.length > maxConditionChips) {
    const visibleCount = Math.max(1, maxConditionChips - 1);
    return {
      named: null,
      complexAnonymous: false,
      conditions: allConditions.slice(0, visibleCount),
      overflow: allConditions.slice(visibleCount),
    };
  }

  return { named: null, complexAnonymous: false, conditions: allConditions, overflow: [] };
}

const CHIP_CLASS =
  'flex max-w-full min-w-0 shrink items-center gap-1 rounded-md bg-accent px-1.5 py-0.5 text-xs whitespace-nowrap text-foreground';
const RESET_BTN_CLASS = 'shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground';

/** Десктопная лента чипов активных фильтров внутри строки поиска `ListToolbar`. */
export function DesktopToolbarChips<T>({
  toolbar,
  activeDefs,
  builtinPresets,
  workspace,
  compactWidth,
  openAdvanced,
}: {
  toolbar: ListToolbarState;
  activeDefs: readonly FilterFieldDef<T>[];
  builtinPresets?: readonly FilterPreset[];
  workspace?: FilterWorkspaceState;
  compactWidth: boolean;
  openAdvanced: (editViewId?: string | null) => void;
}) {
  const chips = resolveToolbarChips({
    toolbar,
    activeDefs,
    builtinPresets,
    workspace,
    maxConditionChips: 2,
  });

  return (
    <div
      className={cn(
        'flex max-w-[80%] min-w-0 shrink items-center gap-1 overflow-hidden',
        compactWidth && 'max-w-[48%] overflow-x-auto [scrollbar-width:none]',
      )}
    >
      {chips.named ? (
        <span className={CHIP_CLASS}>
          {chips.named.isComplex ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openAdvanced(workspace?.activeViewId);
              }}
              title={chips.named.title}
              className="max-w-60 min-w-0 truncate text-left hover:underline"
            >
              {chips.named.label}
            </button>
          ) : (
            <span className="max-w-60 min-w-0 truncate" title={chips.named.title}>
              {chips.named.label}
            </span>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (chips.named?.resetFieldId) toolbar.setFilter(chips.named.resetFieldId, undefined);
              else if (workspace) workspace.resetAll();
              else toolbar.resetAll();
            }}
            aria-label={`${ui.filters.reset}: ${chips.named.label}`}
            className={RESET_BTN_CLASS}
          >
            <X className="size-3" strokeWidth={1.75} />
          </button>
        </span>
      ) : null}
      {chips.complexAnonymous ? (
        <span className={CHIP_CLASS}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openAdvanced(workspace?.activeViewId);
            }}
            className="min-w-0 truncate text-left hover:underline"
          >
            {filtersStrings.panel.advancedFilterLink}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              workspace?.applyAdvancedTree(null);
            }}
            aria-label={`${ui.filters.reset}: ${filtersStrings.panel.advancedFilterLink}`}
            className={RESET_BTN_CLASS}
          >
            <X className="size-3" strokeWidth={1.75} />
          </button>
        </span>
      ) : null}
      {chips.conditions.map((chip) => (
        <span key={chip.id} className={CHIP_CLASS}>
          <span className="max-w-44 min-w-0 truncate" title={chip.text}>
            {chip.text}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toolbar.setFilter(chip.id, undefined);
            }}
            aria-label={`${ui.filters.reset}: ${chip.label}`}
            className={RESET_BTN_CLASS}
          >
            <X className="size-3" strokeWidth={1.75} />
          </button>
        </span>
      ))}
      {chips.overflow.length > 0 ? (
        <span
          className="flex shrink-0 items-center gap-0.5 rounded-md bg-accent px-1.5 py-0.5 text-xs whitespace-nowrap text-foreground"
          title={chips.overflow.map((c) => c.text).join(', ')}
        >
          <span>+{chips.overflow.length}</span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const next = { ...toolbar.filters };
              for (const c of chips.overflow) delete next[c.id];
              toolbar.setFilters(next);
            }}
            aria-label={`${ui.filters.reset}: +${chips.overflow.length}`}
            className={RESET_BTN_CLASS}
          >
            <X className="size-3" strokeWidth={1.75} />
          </button>
        </span>
      ) : null}
    </div>
  );
}
