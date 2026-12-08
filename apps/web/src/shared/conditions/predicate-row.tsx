import {
  CONDITION_TYPE_IN_MAX,
  ui,
  type ConditionPredicate,
  type CustomFieldDefinition,
  type ProcessType,
  type StageOutcome,
  type TaskSystemState,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { X } from 'lucide-react';

import { FieldPredicateInline } from './field-predicate-inline.js';

const SYSTEM_STATES: readonly TaskSystemState[] = ['backlog', 'active', 'paused', 'done', 'closed'];
const OUTCOMES: readonly StageOutcome[] = ['success', 'cancelled', 'rejected'];

/** Одна строка предиката `ConditionPredicate`: вид → параметры → удаление. */
export function PredicateRow({
  predicate,
  allowedKinds,
  definitions,
  taskTypes,
  stageTypeIds,
  stagesByType,
  readOnly,
  makePredicate,
  onChange,
  onRemove,
}: {
  predicate: ConditionPredicate;
  allowedKinds: readonly ConditionPredicate['kind'][];
  definitions: readonly CustomFieldDefinition[];
  taskTypes: readonly ProcessType[];
  stageTypeIds: readonly string[];
  stagesByType: ReadonlyMap<string, readonly { id: string; name: string }[]>;
  readOnly: boolean;
  makePredicate: (kind: ConditionPredicate['kind']) => ConditionPredicate;
  onChange: (next: ConditionPredicate) => void;
  onRemove: () => void;
}) {
  const t = ui.automation.condition;
  const shownKinds = allowedKinds.includes(predicate.kind)
    ? allowedKinds
    : [...allowedKinds, predicate.kind];

  return (
    <div className="flex w-full min-w-0 items-start gap-1">
      <div className="flex min-w-0 flex-1 flex-wrap items-start gap-2">
        <Select
          value={predicate.kind}
          disabled={readOnly}
          onValueChange={(kind) => onChange(makePredicate(kind as ConditionPredicate['kind']))}
        >
          <SelectTrigger
            className="h-8 w-44 min-w-0 text-sm"
            aria-label={ui.automation.settings.predicateKind}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {shownKinds.map((kind) => (
              <SelectItem
                key={kind}
                value={kind}
                disabled={
                  kind !== predicate.kind &&
                  ((kind === 'stage_is' && stageTypeIds.length === 0) ||
                    (kind === 'field' && definitions.length === 0) ||
                    ((kind === 'type_is' || kind === 'type_in') && taskTypes.length === 0))
                }
              >
                {t.predicates[kind]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {predicate.kind === 'type_is' ? (
          <Select
            value={predicate.typeId || undefined}
            disabled={readOnly}
            onValueChange={(typeId) => onChange({ kind: 'type_is', typeId })}
          >
            <SelectTrigger className="h-8 w-52 min-w-0 text-sm" aria-label={t.predicates.type_is}>
              <SelectValue placeholder={t.predicates.type_is} />
            </SelectTrigger>
            <SelectContent position="popper">
              {taskTypes.map((type) => (
                <SelectItem key={type.id} value={type.id}>
                  {type.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        {predicate.kind === 'type_in' ? (
          <div className="flex flex-wrap items-center gap-1" aria-label={t.predicates.type_in}>
            {taskTypes.map((type) => {
              const selected = predicate.typeIds.includes(type.id);
              return (
                <button
                  key={type.id}
                  type="button"
                  disabled={
                    readOnly ||
                    (selected && predicate.typeIds.length <= 1) ||
                    (!selected && predicate.typeIds.length >= CONDITION_TYPE_IN_MAX)
                  }
                  onClick={() => {
                    const next = selected
                      ? predicate.typeIds.filter((id) => id !== type.id)
                      : [...predicate.typeIds, type.id];
                    if (next.length > 0 && next.length <= CONDITION_TYPE_IN_MAX) {
                      onChange({ kind: 'type_in', typeIds: next });
                    }
                  }}
                  className={
                    selected
                      ? 'rounded-md border border-primary/50 bg-primary/10 px-2 py-1 text-xs font-medium text-primary whitespace-nowrap'
                      : 'rounded-md border border-border bg-background px-2 py-1 text-xs text-muted-foreground hover:text-foreground whitespace-nowrap'
                  }
                >
                  {type.name}
                </button>
              );
            })}
          </div>
        ) : null}

        {predicate.kind === 'stage_is' ? (
          stageTypeIds.length === 0 ? (
            <span className="flex h-8 items-center text-xs text-muted-foreground">
              {t.stageNeedsType}
            </span>
          ) : (
            <Select
              value={predicate.stageId || undefined}
              disabled={readOnly}
              onValueChange={(stageId) => onChange({ kind: 'stage_is', stageId })}
            >
              <SelectTrigger
                className="h-8 w-52 min-w-0 text-sm"
                aria-label={t.predicates.stage_is}
              >
                <SelectValue placeholder={t.predicates.stage_is} />
              </SelectTrigger>
              <SelectContent position="popper">
                {stageTypeIds.flatMap((typeId) =>
                  (stagesByType.get(typeId) ?? []).map((stage) => (
                    <SelectItem key={`${typeId}:${stage.id}`} value={stage.id}>
                      {stage.name}
                    </SelectItem>
                  )),
                )}
              </SelectContent>
            </Select>
          )
        ) : null}

        {predicate.kind === 'system_state' ? (
          <Select
            value={predicate.state}
            disabled={readOnly}
            onValueChange={(state) =>
              onChange({ kind: 'system_state', state: state as TaskSystemState })
            }
          >
            <SelectTrigger
              className="h-8 w-44 min-w-0 text-sm"
              aria-label={t.predicates.system_state}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {SYSTEM_STATES.map((state) => (
                <SelectItem key={state} value={state}>
                  {ui.automation.bands[state]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        {predicate.kind === 'outcome' ? (
          <Select
            value={predicate.outcome}
            disabled={readOnly}
            onValueChange={(outcome) =>
              onChange({ kind: 'outcome', outcome: outcome as StageOutcome })
            }
          >
            <SelectTrigger className="h-8 w-44 min-w-0 text-sm" aria-label={t.predicates.outcome}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {OUTCOMES.map((outcome) => (
                <SelectItem key={outcome} value={outcome}>
                  {outcome === 'success'
                    ? ui.automation.outcomeSuccess
                    : outcome === 'cancelled'
                      ? ui.automation.outcomeCancelled
                      : ui.automation.outcomeRejected}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        {predicate.kind === 'field' ? (
          <FieldPredicateInline
            predicate={predicate}
            definitions={definitions}
            readOnly={readOnly}
            onChange={onChange}
          />
        ) : null}
      </div>

      {!readOnly ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground hover:text-danger"
          aria-label={ui.automation.settings.removeRule}
          onClick={onRemove}
        >
          <X className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}
