import {
  customFieldKey,
  ui,
  type CustomFieldDefinition,
  type FolderIndicatorDef,
  type FolderIndicatorPointerMode,
  type FolderIndicatorRegistryOrder,
  type FolderIndicatorTaskOrder,
  type ProcessType,
} from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { PredicateListEditor } from '../../../../shared/conditions/predicate-list-editor.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';

/** Секции специфических настроек указателя или сводки показателя (#865). */
export function NodeKindIndicatorModeFields({
  draft,
  canSetup,
  taskFields,
  regFields,
  taskTypes,
  onChange,
}: {
  draft: FolderIndicatorDef;
  canSetup: boolean;
  taskFields: readonly CustomFieldDefinition[];
  regFields: readonly CustomFieldDefinition[];
  taskTypes: readonly ProcessType[];
  onChange: (next: FolderIndicatorDef) => void;
}) {
  const s = ui.nodeKinds.indicators;
  const fieldsForSource =
    draft.source.kind === 'folder_tasks'
      ? taskFields
      : regFields.filter((f) =>
          f.bindings.registryIds.includes(
            draft.source.kind === 'registry_rows' ? draft.source.registryId : '',
          ),
        );
  const numericFields = fieldsForSource.filter(
    (f) => f.type === 'number' || f.type === 'duration' || f.type === 'money' || f.type === 'date',
  );

  if (draft.kind === 'pointer') {
    const pointerSource = draft.source;
    return (
      <>
        {pointerSource.kind === 'folder_tasks' ? (
          <>
            <PanelField label={s.fieldMode}>
              <Select
                value={pointerSource.mode}
                disabled={!canSetup}
                onValueChange={(mode) =>
                  onChange({
                    ...draft,
                    source: { ...pointerSource, mode: mode as FolderIndicatorPointerMode },
                  })
                }
              >
                <SelectTrigger className="h-8 w-full text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="active_or_issued">{s.modeActiveOrIssued}</SelectItem>
                  <SelectItem value="active_only">{s.modeActiveOnly}</SelectItem>
                  <SelectItem value="issued_only">{s.modeIssuedOnly}</SelectItem>
                  <SelectItem value="any_non_cancelled">{s.modeAnyNonCancelled}</SelectItem>
                </SelectContent>
              </Select>
            </PanelField>

            <PanelField label={s.fieldOrder}>
              <Select
                value={pointerSource.order}
                disabled={!canSetup}
                onValueChange={(order) =>
                  onChange({
                    ...draft,
                    source: { ...pointerSource, order: order as FolderIndicatorTaskOrder },
                  })
                }
              >
                <SelectTrigger className="h-8 w-full text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="newest">{s.orderNewest}</SelectItem>
                  <SelectItem value="nearest_deadline">{s.orderNearestDeadline}</SelectItem>
                  <SelectItem value="latest_issued">{s.orderLatestIssued}</SelectItem>
                  <SelectItem value="latest_updated">{s.orderLatestUpdated}</SelectItem>
                  <SelectItem value="oldest">{s.orderOldest}</SelectItem>
                </SelectContent>
              </Select>
            </PanelField>

            <PanelField label={s.fieldExtract}>
              <Select
                value={pointerSource.extract.kind}
                disabled={!canSetup}
                onValueChange={(kind) => {
                  const nextExtract =
                    kind === 'field'
                      ? { kind: 'field' as const, fieldId: taskFields[0]?.id ?? '' }
                      : ({ kind } as typeof pointerSource.extract);
                  onChange({ ...draft, source: { ...pointerSource, extract: nextExtract } });
                }}
              >
                <SelectTrigger className="h-8 w-full text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="stage">{s.extractStage}</SelectItem>
                  <SelectItem value="task_ref">{s.extractTaskRef}</SelectItem>
                  <SelectItem value="assignee">{s.extractAssignee}</SelectItem>
                  <SelectItem value="deadline">{s.extractDeadline}</SelectItem>
                  <SelectItem value="field">{s.extractField}</SelectItem>
                </SelectContent>
              </Select>
            </PanelField>
          </>
        ) : (
          <>
            <PanelField label={s.fieldOrder}>
              <Select
                value={pointerSource.order}
                disabled={!canSetup}
                onValueChange={(order) =>
                  onChange({
                    ...draft,
                    source: { ...pointerSource, order: order as FolderIndicatorRegistryOrder },
                  })
                }
              >
                <SelectTrigger className="h-8 w-full text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="newest">{s.orderNewest}</SelectItem>
                  <SelectItem value="latest_updated">{s.orderLatestUpdated}</SelectItem>
                  <SelectItem value="oldest">{s.orderOldest}</SelectItem>
                </SelectContent>
              </Select>
            </PanelField>

            <PanelField label={s.fieldExtract}>
              <Select
                value={pointerSource.extract.kind}
                disabled={!canSetup}
                onValueChange={(kind) => {
                  const nextExtract =
                    kind === 'field'
                      ? { kind: 'field' as const, fieldId: fieldsForSource[0]?.id ?? '' }
                      : { kind: 'row_number' as const };
                  onChange({ ...draft, source: { ...pointerSource, extract: nextExtract } });
                }}
              >
                <SelectTrigger className="h-8 w-full text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="row_number">{s.extractRowNumber}</SelectItem>
                  <SelectItem value="field">{s.extractField}</SelectItem>
                </SelectContent>
              </Select>
            </PanelField>
          </>
        )}

        {pointerSource.extract.kind === 'field' ? (
          <PanelField label={s.fieldAttribute}>
            <Select
              value={pointerSource.extract.fieldId}
              disabled={!canSetup}
              onValueChange={(fieldId) =>
                onChange({
                  ...draft,
                  source: { ...pointerSource, extract: { kind: 'field', fieldId } },
                } as FolderIndicatorDef)
              }
            >
              <SelectTrigger className="h-8 w-full text-sm">
                <SelectValue placeholder={s.attributePlaceholder} />
              </SelectTrigger>
              <SelectContent position="popper">
                {fieldsForSource.map((f) => (
                  <SelectItem key={f.id} value={f.id}>
                    {f.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </PanelField>
        ) : null}
      </>
    );
  }

  return (
    <>
      <PanelField label={s.fieldAggregate}>
        <Select
          value={draft.aggregate.fn}
          disabled={!canSetup}
          onValueChange={(fn) => {
            const firstNum = numericFields[0]?.id;
            const nextAgg =
              fn === 'count'
                ? { fn: 'count' as const }
                : fn === 'any'
                  ? { fn: 'any' as const }
                  : fn === 'ratio'
                    ? { fn: 'ratio' as const, match: [{ kind: 'result_issued' as const }] }
                    : fn === 'all'
                      ? { fn: 'all' as const, match: [{ kind: 'result_issued' as const }] }
                      : {
                          fn: fn as 'sum' | 'min' | 'max',
                          field: (firstNum ? customFieldKey(firstNum) : '') as `cf.${string}`,
                        };
            onChange({ ...draft, aggregate: nextAgg });
          }}
        >
          <SelectTrigger className="h-8 w-full text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value="count">{s.aggCount}</SelectItem>
            {draft.source.kind === 'folder_tasks' ? (
              <>
                <SelectItem value="ratio">{s.aggRatio}</SelectItem>
                <SelectItem value="all">{s.aggAll}</SelectItem>
              </>
            ) : null}
            <SelectItem value="any">{s.aggAny}</SelectItem>
            <SelectItem value="sum">{s.aggSum}</SelectItem>
            <SelectItem value="min">{s.aggMin}</SelectItem>
            <SelectItem value="max">{s.aggMax}</SelectItem>
          </SelectContent>
        </Select>
      </PanelField>

      {(draft.aggregate.fn === 'ratio' || draft.aggregate.fn === 'all') &&
      draft.source.kind === 'folder_tasks' ? (
        <PanelField label={s.fieldMatch}>
          <PredicateListEditor
            predicates={draft.aggregate.match}
            targetModule="task"
            definitions={taskFields}
            taskTypes={taskTypes}
            contextTypeIds={draft.source.typeIds}
            readOnly={!canSetup}
            emptyHint={s.matchEmpty}
            onChange={(match) =>
              onChange({
                ...draft,
                aggregate: { ...draft.aggregate, match } as typeof draft.aggregate,
              })
            }
          />
        </PanelField>
      ) : null}

      {draft.aggregate.fn === 'sum' ||
      draft.aggregate.fn === 'min' ||
      draft.aggregate.fn === 'max' ? (
        <PanelField label={s.fieldAttribute}>
          <Select
            value={draft.aggregate.field}
            disabled={!canSetup}
            onValueChange={(field) =>
              onChange({
                ...draft,
                aggregate: {
                  fn: draft.aggregate.fn as 'sum' | 'min' | 'max',
                  field: field as typeof draft.aggregate.field,
                },
              })
            }
          >
            <SelectTrigger className="h-8 w-full text-sm">
              <SelectValue placeholder={s.attributePlaceholder} />
            </SelectTrigger>
            <SelectContent position="popper">
              {draft.source.kind === 'folder_tasks' ? (
                <>
                  <SelectItem value="spentMinutes">{s.fieldSpentMinutes}</SelectItem>
                  <SelectItem value="plannedMinutes">{s.fieldPlannedMinutes}</SelectItem>
                </>
              ) : null}
              {numericFields.map((f) => (
                <SelectItem key={f.id} value={customFieldKey(f.id)}>
                  {f.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PanelField>
      ) : null}
    </>
  );
}
