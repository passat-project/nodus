import {
  BUILTIN_TASK_RECENT_14D_ID,
  effectiveFilterTree,
  filtersStrings,
  type FilterGroup,
  type SavedView,
  type SavedViewTaskScope,
} from '@nodus/contracts';

import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset } from './use-list-toolbar.js';

/** Черновик из окна «Расширенный фильтр», передаваемый в диалог «Применить для всех». */
export interface ApplyForAllDraft {
  editingViewId: string | null;
  editingBuiltin: string | null;
  name: string;
  includeColumns: boolean;
  taskScope?: SavedViewTaskScope;
  tree: FilterGroup | null;
}

/** Что именно будет закреплено по умолчанию при включённой галочке «Применить для всех». */
export type ApplyDefaultsTarget =
  | { kind: 'company'; view: SavedView }
  | { kind: 'personal'; view: SavedView }
  | { kind: 'builtin'; builtinId: string; label: string }
  | {
      kind: 'draft';
      suggestedName: string;
      tree: FilterGroup;
      includeColumns: boolean;
      taskScope?: SavedViewTaskScope;
    }
  | { kind: 'clear' };

/** Параметры подтверждения команды Администратора «Применить для всех». */
export interface ApplyDefaultsConfirmOptions {
  applyDefaultFilter: boolean;
  applyVisibleFields: boolean;
  /** Имя нового общего фильтра при сохранении несохранённых условий перед раскаткой. */
  newCompanyViewName?: string;
  /** Повысить указанный личный фильтр до уровня компании перед закреплением. */
  promoteActivePersonalView?: boolean;
  /** Явное подтверждение сброса корпоративного фильтра по умолчанию в `null`. */
  allowClearDefault?: boolean;
  /** Явный идентификатор сохранённого фильтра (например, выбранного в «Расширенном фильтре»). */
  targetViewId?: string | null;
  /** Явный идентификатор встроенного пресета (например, выбранного в «Расширенном фильтре»). */
  targetBuiltinId?: string | null;
  /** Несохранённое дерево условий, которое нужно зафиксировать перед раскаткой. */
  treeOverride?: FilterGroup | null;
  /** Сохранять ли колонки и сортировку вместе с новым или обновляемым общим фильтром. */
  includeColumns?: boolean;
  /** Охват задач (`mine` | `all`) для нового или обновляемого общего фильтра (#1962). */
  taskScope?: SavedViewTaskScope;
}

/** Возвращает человекочитаемое название встроенного пресета. */
function builtinLabelOf(builtinId: string, builtinPresets: readonly FilterPreset[]): string {
  if (builtinId === BUILTIN_TASK_RECENT_14D_ID) return filtersStrings.panel.builtinRecent14d;
  return builtinPresets.find((p) => p.id === builtinId)?.name ?? builtinId;
}

/** Проверяет равенство двух деревьев условий по сериализованному JSON. */
function sameTree(a: FilterGroup | null | undefined, b: FilterGroup | null | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Собирает черновик «Применить для всех» из уже созданного/повышенного `SavedView`. */
export function draftFromSavedView(view: SavedView): ApplyForAllDraft {
  return {
    editingViewId: view.id,
    editingBuiltin: null,
    name: view.name,
    includeColumns: view.includeColumns,
    ...(view.taskScope ? { taskScope: view.taskScope } : {}),
    tree: effectiveFilterTree(view),
  };
}

/** Собирает черновик «Применить для всех» из локального состояния мобильной шторки. */
export function draftFromMobileSheet(params: {
  views: readonly SavedView[] | undefined;
  draftViewId: string | null;
  draftBuiltinId: string | null;
  draftTree: FilterGroup | null;
}): ApplyForAllDraft {
  const view = params.draftViewId
    ? params.views?.find((v) => v.id === params.draftViewId)
    : undefined;
  return {
    editingViewId: params.draftViewId,
    editingBuiltin: params.draftBuiltinId,
    name: view?.name ?? '',
    includeColumns: view?.includeColumns ?? false,
    tree: params.draftTree,
  };
}

/** Выбирает дерево мобильной шторки: при нетронутом сложном фильтре берёт серверное `fullTree`. */
export function resolveMobileDraftTree(params: {
  draftDirty: boolean;
  workspace?: { hasComplexTree: boolean; serverFilter: { fullTree: FilterGroup | null } };
  rawDraftTree: FilterGroup | null;
}): FilterGroup | null {
  return !params.draftDirty && params.workspace?.hasComplexTree
    ? (params.workspace.serverFilter.fullTree ?? params.rawDraftTree)
    : params.rawDraftTree;
}

/**
 * Ошибка второго шага при двухшаговой операции (фильтр уже сохранён/повышен в `company`,
 * но закрепление по умолчанию не удалось). Позволяет UI закрыть форму создания или
 * переключить диалог на уже созданный вид, чтобы повторный клик не плодил дубли (#1744).
 */
export class PartialApplyDefaultError extends Error {
  constructor(
    public readonly view: SavedView,
    cause: unknown,
  ) {
    super('Saved view applied without setting company default', { cause });
    this.name = 'PartialApplyDefaultError';
  }
}

/**
 * Вычисляет явную цель команды «Применить для всех», чтобы администратор никогда
 * не получил молчаливый сброс корпоративного дефолта в `null` при несохранённом
 * или личном фильтре.
 */
export function resolveApplyDefaultsTarget({
  workspace,
  builtinPresets = [],
  draft,
}: {
  workspace: FilterWorkspaceState;
  builtinPresets?: readonly FilterPreset[];
  draft?: ApplyForAllDraft | null;
}): ApplyDefaultsTarget {
  if (draft) {
    if (draft.editingBuiltin) {
      return {
        kind: 'builtin',
        builtinId: draft.editingBuiltin,
        label: builtinLabelOf(draft.editingBuiltin, builtinPresets),
      };
    }
    const draftView = draft.editingViewId
      ? workspace.views.find((v) => v.id === draft.editingViewId)
      : undefined;
    const matchesSaved =
      draftView !== undefined &&
      sameTree(draft.tree, effectiveFilterTree(draftView)) &&
      draft.includeColumns === draftView.includeColumns &&
      (draft.taskScope === undefined || draft.taskScope === (draftView.taskScope ?? 'mine'));
    if (matchesSaved) {
      return draftView.level === 'company'
        ? { kind: 'company', view: draftView }
        : { kind: 'personal', view: draftView };
    }
    if ((draft.tree && draft.tree.items.length > 0) || draft.taskScope === 'all') {
      return {
        kind: 'draft',
        suggestedName: draft.name.trim(),
        tree: draft.tree ?? { kind: 'group', logic: 'and', items: [] },
        includeColumns: draft.includeColumns,
        ...(draft.taskScope ? { taskScope: draft.taskScope } : {}),
      };
    }
    return { kind: 'clear' };
  }

  const activeView = workspace.activeViewId
    ? workspace.views.find((v) => v.id === workspace.activeViewId)
    : undefined;
  if (activeView) {
    return activeView.level === 'company'
      ? { kind: 'company', view: activeView }
      : { kind: 'personal', view: activeView };
  }
  if (workspace.activeBuiltinId) {
    return {
      kind: 'builtin',
      builtinId: workspace.activeBuiltinId,
      label: builtinLabelOf(workspace.activeBuiltinId, builtinPresets),
    };
  }
  const fullTree = workspace.serverFilter.fullTree;
  if (fullTree && fullTree.items.length > 0) {
    return {
      kind: 'draft',
      suggestedName: '',
      tree: fullTree,
      includeColumns: false,
    };
  }
  return { kind: 'clear' };
}
