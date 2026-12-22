import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { useMemo } from 'react';
import {
  listSystemFieldLabel,
  ui,
  type CustomFieldFilterPreviewBody,
  type CustomFieldFilterPreviewResponse,
  type FilterableRefFieldType,
  type FilterGroup,
  type FilterRule,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { api } from '../../../../shared/api-client.js';
import { useNodeKinds } from '../../../../shared/api/node-kinds.js';
import { useProjectsList } from '../../../../shared/api/projects-list.js';
import { useCustomFieldFilterDefs } from '../../../../shared/custom-fields/filter-defs.js';
import { customFieldValuesOf } from '../../../../shared/custom-fields/queries.js';
import { plural } from '../../../../shared/lib/format.js';
import { useDebouncedValue } from '../../../../shared/lib/use-debounced-value.js';
import { operatorsForFieldType } from '../../../../shared/views/advanced-filter-rule-row.js';
import { AdvancedFilterRulesBuilder } from '../../../../shared/views/advanced-filter-rules-builder.js';
import { counterpartyFilterDefs } from '../../../../shared/views/counterparty-filter-fields.js';
import { useEmployeeFilterDefs } from '../../../../shared/views/employee-filter-fields.js';
import { CLOSED_SLICE_FIELD_ID } from '../../../../shared/views/filter-tree-codec.js';
import type { FilterFieldDef } from '../../../../shared/views/list-filters.js';
import {
  PROJECT_ATTR_FILTER_EXCLUDE,
  useProjectAttrFilterDefs,
} from '../../../../shared/views/project-filter-fields.js';
import {
  TASK_EXCLUDE_FROM_SERVER_TREE,
  useTaskFilterDefs,
} from '../../../../shared/views/task-filter-fields.js';
import {
  LETTER_EXCLUDE_FROM_SERVER_TREE,
  useLetterFilterDefs,
} from '../../../../shared/views/use-letter-filter-defs.js';

const EMPTY_TREE: FilterGroup = { kind: 'group', logic: 'and', items: [] };

/**
 * Реестр фильтруемых полей папок (узлов структуры) для конструктора фильтра атрибута (#1749).
 */
function useNodeAttrFilterDefs(enabled: boolean): FilterFieldDef<unknown>[] {
  const { data: kinds = [] } = useNodeKinds({ enabled });
  const { data: projects } = useProjectsList({ enabled });
  const customDefs = useCustomFieldFilterDefs('node', customFieldValuesOf, { enabled });

  return useMemo(() => {
    if (!enabled) return [];
    const base: FilterFieldDef<unknown>[] = [
      {
        id: 'kind',
        label: listSystemFieldLabel('folder', 'kind'),
        type: 'select',
        options: kinds
          .filter((k) => k.archivedAt === null)
          .map((k) => ({ value: k.id, label: k.name })),
        match: () => true,
      },
      {
        id: 'name',
        label: listSystemFieldLabel('folder', 'name'),
        type: 'text',
        match: () => true,
      },
      {
        id: 'project',
        label: ui.tasks.project,
        type: 'select',
        options: (projects?.items ?? []).map((p) => ({
          value: p.id,
          label: p.code ? `${p.code} ${p.name}` : p.name,
        })),
        match: () => true,
      },
    ];
    return [...base, ...(customDefs as unknown as FilterFieldDef<unknown>[])];
  }, [enabled, kinds, projects, customDefs]);
}

/**
 * Полноширинная секция «Фильтр выбора» в окне определения ссылочного атрибута (#1749):
 * переиспользует `AdvancedFilterRulesBuilder` и запрашивает живой предпросмотр
 * `POST /api/v1/custom-fields/filter-preview` с дебаунсом 250 мс.
 */
export function FieldFilterSection({
  fieldType,
  registryId,
  value,
  disabled,
  onChange,
}: {
  fieldType: FilterableRefFieldType;
  /** Идентификатор целевого реестра (обязателен для `registry_row`). */
  registryId?: string;
  value: FilterGroup | null | undefined;
  disabled: boolean;
  onChange: (next: FilterGroup | null) => void;
}) {
  const tree = value ?? EMPTY_TREE;
  const projectDefs = useProjectAttrFilterDefs({ enabled: fieldType === 'project' });
  const taskDefs = useTaskFilterDefs({ enabled: fieldType === 'task' });
  const letterDefs = useLetterFilterDefs({ enabled: fieldType === 'letter' });
  const employeeDefs = useEmployeeFilterDefs({ enabled: fieldType === 'user' });
  const nodeDefs = useNodeAttrFilterDefs(fieldType === 'node');
  const registryDefs = useCustomFieldFilterDefs('registry', customFieldValuesOf, {
    registryId,
    enabled: fieldType === 'registry_row' && Boolean(registryId),
  });
  const cpDefs = useMemo(
    () => (fieldType === 'counterparty' ? counterpartyFilterDefs() : []),
    [fieldType],
  );

  const { defs, excludeFieldIds } = useMemo<{
    defs: readonly FilterFieldDef<unknown>[];
    excludeFieldIds?: ReadonlySet<string>;
  }>(() => {
    const asUnknown = <T,>(list: readonly FilterFieldDef<T>[]) =>
      list as unknown as readonly FilterFieldDef<unknown>[];
    switch (fieldType) {
      case 'project':
        return { defs: asUnknown(projectDefs), excludeFieldIds: PROJECT_ATTR_FILTER_EXCLUDE };
      case 'task':
        return { defs: asUnknown(taskDefs), excludeFieldIds: TASK_EXCLUDE_FROM_SERVER_TREE };
      case 'letter':
        return { defs: asUnknown(letterDefs), excludeFieldIds: LETTER_EXCLUDE_FROM_SERVER_TREE };
      case 'counterparty':
        return { defs: asUnknown(cpDefs) };
      case 'user':
        return { defs: asUnknown(employeeDefs) };
      case 'node':
        return { defs: nodeDefs };
      case 'registry_row':
        return { defs: asUnknown(registryDefs) };
    }
  }, [fieldType, projectDefs, taskDefs, letterDefs, cpDefs, employeeDefs, nodeDefs, registryDefs]);

  const firstSelectable = useMemo(
    () =>
      defs.find(
        (d) =>
          !d.hidden &&
          d.type !== 'toggle' &&
          d.id !== CLOSED_SLICE_FIELD_ID &&
          !excludeFieldIds?.has(d.id),
      ),
    [defs, excludeFieldIds],
  );

  /** Создаёт пустое правило с первым доступным полем и оператором сущности. */
  const makeBlankRule = (): FilterRule => {
    const field = firstSelectable?.id ?? 'name';
    const op = firstSelectable
      ? (operatorsForFieldType(firstSelectable.type, firstSelectable.booleanValue === true)[0] ??
        'eq')
      : 'eq';
    return {
      kind: 'rule',
      field,
      op,
      ...(firstSelectable?.booleanValue ? { value: false } : {}),
    };
  };

  const hasRules = tree.items.length > 0;
  const debouncedTree = useDebouncedValue(tree, 250);
  const treeJson = JSON.stringify(tree);
  const debouncedJson = JSON.stringify(debouncedTree);
  const isDebouncing = hasRules && treeJson !== debouncedJson;
  const canPreview =
    debouncedTree.items.length > 0 && (fieldType !== 'registry_row' || Boolean(registryId));
  const previewQuery = useQuery({
    // Отдельный префикс (не `['custom-fields']`): оптимистичные правки реестра
    // обходят `['custom-fields']` как списки `CustomFieldDefinition[]`.
    queryKey: ['custom-field-filter-preview', fieldType, registryId ?? '', debouncedJson],
    queryFn: ({ signal }) => {
      const body: CustomFieldFilterPreviewBody = {
        type: fieldType,
        filterTree: debouncedTree,
        ...(fieldType === 'registry_row' && registryId ? { registryId } : {}),
      };
      return api<CustomFieldFilterPreviewResponse>('/custom-fields/filter-preview', {
        method: 'POST',
        body,
        signal,
      });
    },
    enabled: canPreview,
    staleTime: 10_000,
  });

  const needsRegistry = fieldType === 'registry_row' && !registryId;
  const d = ui.customFields.dialog;
  const entityForms = d.filterPreviewEntities[fieldType];

  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <NodeLabel label={d.filterSection} />
        <div className="flex items-center gap-2">
          {hasRules && (isDebouncing || previewQuery.isFetching || previewQuery.data) ? (
            <span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-muted px-2 text-xs text-secondary-foreground tabular-nums">
              {isDebouncing || (previewQuery.isFetching && !previewQuery.data) ? (
                <span className="text-muted-foreground optical-center">
                  {d.filterPreviewLoading}
                </span>
              ) : previewQuery.data ? (
                <>
                  <span className="optical-center">
                    {d.filterPreviewCount(
                      previewQuery.data.count,
                      plural(previewQuery.data.count, entityForms),
                    )}
                  </span>
                  {previewQuery.data.hasDynamicActor ? (
                    <span className="text-muted-foreground optical-center">
                      · {d.filterPreviewDynamic}
                    </span>
                  ) : null}
                </>
              ) : null}
            </span>
          ) : null}
          {hasRules && !disabled ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => onChange(null)}
            >
              <RotateCcw className="size-3" strokeWidth={1.75} />
              {d.filterReset}
            </Button>
          ) : null}
        </div>
      </div>

      {needsRegistry ? (
        <p className="rounded-md bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
          {d.filterRegistryRequired}
        </p>
      ) : (
        <div className="rounded-lg border border-border/80 bg-muted/20 p-3">
          <AdvancedFilterRulesBuilder
            tree={tree}
            defs={defs}
            excludeFieldIds={excludeFieldIds}
            disabled={disabled}
            compact
            hideHeader
            emptyHint={d.filterEnable}
            makeBlankRule={makeBlankRule}
            onChange={(updater) => {
              const next = updater(tree);
              onChange(next.items.length > 0 ? next : null);
            }}
          />
        </div>
      )}

      {previewQuery.data && previewQuery.data.warnings.length > 0 ? (
        <div className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs text-warning">
          <AlertTriangle className="mt-0.5 size-[0.8rem] shrink-0" strokeWidth={1.75} />
          <span>{d.filterWarningDeletedField}</span>
        </div>
      ) : null}

      <p className="text-xs text-muted-foreground">{d.filterHint}</p>
    </section>
  );
}
