import type { FolderIndicatorDef } from '@nodus/contracts';

/** Переключить вид показателя («указатель» ↔ «сводка») с сохранением общих полей. */
export function switchIndicatorKind(
  draft: FolderIndicatorDef,
  nextKind: 'pointer' | 'summary',
): FolderIndicatorDef {
  if (draft.kind === nextKind) return draft;
  if (nextKind === 'pointer') {
    return {
      id: draft.id,
      kind: 'pointer',
      name: draft.name,
      showInTree: draft.showInTree,
      source: {
        kind: 'folder_tasks',
        typeIds: [],
        mode: 'active_or_issued',
        order: 'newest',
        extract: { kind: 'stage' },
      },
      where: [],
    };
  }
  return {
    id: draft.id,
    kind: 'summary',
    name: draft.name,
    showInTree: draft.showInTree,
    source: { kind: 'folder_tasks', typeIds: [] },
    where: [],
    aggregate: { fn: 'ratio', match: [{ kind: 'result_issued' }] },
  };
}

/** Переключить источник показателя («задачи папки» ↔ «строки реестра»). */
export function switchIndicatorSource(
  draft: FolderIndicatorDef,
  sourceKind: 'folder_tasks' | 'registry_rows',
  firstRegistryId: string,
  firstRegistryFieldId = '',
): FolderIndicatorDef {
  if (draft.kind === 'pointer') {
    return {
      ...draft,
      source:
        sourceKind === 'folder_tasks'
          ? {
              kind: 'folder_tasks',
              typeIds: [],
              mode: 'active_or_issued',
              order: 'newest',
              extract: { kind: 'stage' },
            }
          : {
              kind: 'registry_rows',
              registryId: firstRegistryId,
              order: 'newest',
              extract: { kind: 'field', fieldId: firstRegistryFieldId },
            },
    };
  }
  // Для строк реестра предикат задач `result_issued` не применим: сбрасываем `ratio`/`all` на `count`.
  const nextAggregate =
    sourceKind === 'registry_rows' &&
    (draft.aggregate.fn === 'ratio' || draft.aggregate.fn === 'all')
      ? ({ fn: 'count' } as const)
      : draft.aggregate;
  return {
    ...draft,
    source:
      sourceKind === 'folder_tasks'
        ? { kind: 'folder_tasks', typeIds: [] }
        : { kind: 'registry_rows', registryId: firstRegistryId },
    aggregate: nextAggregate,
  };
}

/** Проверка полноты черновика показателя перед сохранением. */
export function canSubmitIndicator(draft: FolderIndicatorDef | null): boolean {
  if (!draft || !draft.name.trim()) return false;
  if (draft.source.kind === 'registry_rows' && !draft.source.registryId) return false;
  if (draft.kind === 'pointer' && draft.source.extract.kind === 'field') {
    if (!draft.source.extract.fieldId) return false;
  }
  if (
    draft.kind === 'summary' &&
    (draft.aggregate.fn === 'sum' || draft.aggregate.fn === 'min' || draft.aggregate.fn === 'max')
  ) {
    const field = draft.aggregate.field;
    if (!field || !field.startsWith('cf.') || field.length <= 3) return false;
  }
  return true;
}
