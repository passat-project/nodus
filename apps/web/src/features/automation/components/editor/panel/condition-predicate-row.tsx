import type {
  ConditionPredicate,
  CustomFieldDefinition,
  StageOutcome,
  TaskSystemState,
} from '@nodus/contracts';
import { CONDITION_TYPE_IN_MAX, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { X } from 'lucide-react';

import { FieldPredicateControls } from './condition-field-predicate.js';

const SYSTEM_STATES = ['backlog', 'active', 'paused', 'done', 'closed'] as const;
const OUTCOMES = ['success', 'cancelled', 'rejected'] as const;

/**
 * Строка «Где» конструктора выборки (#635; фраза — #1076): что проверить
 * (тип записи, значение поля, статус, группа статуса, итог, «результат
 * выдан») → его параметры в той же строке → убрать. Смена «что проверить»
 * заменяет условие заготовкой нового вида (`make`). Статус активен только
 * при типе записи в той же выборке (грамматика публикации).
 */
export function ConditionPredicateRow({
  predicate,
  kinds,
  types,
  typeIsIds,
  stagesByType,
  definitions,
  indicators = [],
  readOnly,
  make,
  onChange,
  onRemove,
}: {
  predicate: ConditionPredicate;
  /** Условия, осмысленные у вида записей выборки. */
  kinds: readonly ConditionPredicate['kind'][];
  /** Живые типы вида записей (пикер «Тип записи»). */
  types: readonly { id: string; name: string }[];
  /** Типы из «Тип записи» этой выборки: статус выбирается по ним. */
  typeIsIds: readonly string[];
  stagesByType: ReadonlyMap<string, readonly { id: string; name: string }[]>;
  /** Атрибуты вида записей выборки (задач, писем, проекта или папок). */
  definitions: readonly CustomFieldDefinition[];
  /** Показатели папок (`ind.<uuid>`, #557) при выборке по папкам. */
  indicators?: readonly { id: string; name: string }[];
  readOnly: boolean;
  make: (kind: ConditionPredicate['kind']) => ConditionPredicate | null;
  onChange: (predicate: ConditionPredicate) => void;
  onRemove: () => void;
}) {
  const t = ui.automation.condition;
  const shownKinds = kinds.includes(predicate.kind) ? kinds : [...kinds, predicate.kind];
  const hasLoadedStages = typeIsIds.some((id) => (stagesByType.get(id)?.length ?? 0) > 0);

  return (
    <div className="flex w-full min-w-0 items-start gap-1">
      <div className="flex min-w-0 flex-wrap items-start gap-2">
        <Select
          value={predicate.kind}
          disabled={readOnly}
          onValueChange={(kind) => {
            const next = make(kind as ConditionPredicate['kind']);
            if (next) onChange(next);
          }}
        >
          <SelectTrigger className="w-44 min-w-0" aria-label={ui.automation.settings.predicateKind}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {shownKinds.map((kind) => (
              <SelectItem
                key={kind}
                value={kind}
                disabled={
                  kind !== predicate.kind &&
                  ((kind === 'stage_is' && !hasLoadedStages) ||
                    ((kind === 'type_is' || kind === 'type_in') && types.length === 0) ||
                    (kind === 'field' && definitions.length === 0 && indicators.length === 0))
                }
                title={kind === 'stage_is' && typeIsIds.length === 0 ? t.stageNeedsType : undefined}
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
            <SelectTrigger className="w-60 min-w-0" aria-label={t.predicates.type_is}>
              <SelectValue placeholder={t.predicates.type_is} />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              {types.map((type) => (
                <SelectItem key={type.id} value={type.id}>
                  {type.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        {predicate.kind === 'type_in' ? (
          <div className="flex flex-wrap items-center gap-1" aria-label={t.predicates.type_in}>
            {types.map((type) => {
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
          typeIsIds.length === 0 ? (
            <span className="flex h-8 items-center text-xs text-muted-foreground">
              {t.stageNeedsType}
            </span>
          ) : (
            <Select
              value={predicate.stageId || undefined}
              disabled={readOnly}
              onValueChange={(stageId) => onChange({ kind: 'stage_is', stageId })}
            >
              <SelectTrigger className="w-60 min-w-0" aria-label={t.predicates.stage_is}>
                <SelectValue placeholder={t.predicates.stage_is} />
              </SelectTrigger>
              <SelectContent position="popper" className="nokey">
                {typeIsIds.flatMap((typeId) =>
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
            <SelectTrigger className="w-52 min-w-0" aria-label={t.predicates.system_state}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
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
            <SelectTrigger className="w-52 min-w-0" aria-label={t.predicates.outcome}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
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

        {predicate.kind === 'result_issued' ? (
          <span className="flex min-h-8 items-center text-xs break-words text-muted-foreground">
            {ui.automation.resultIssuedHint}
          </span>
        ) : null}

        {predicate.kind === 'field' ? (
          <FieldPredicateControls
            predicate={predicate}
            definitions={definitions}
            indicators={indicators}
            readOnly={readOnly}
            onChange={onChange}
          />
        ) : null}
      </div>
      {readOnly ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="shrink-0 text-muted-foreground"
          aria-label={ui.automation.settings.removePredicate}
          title={ui.automation.settings.removePredicate}
          onClick={onRemove}
        >
          <X />
        </Button>
      )}
    </div>
  );
}
