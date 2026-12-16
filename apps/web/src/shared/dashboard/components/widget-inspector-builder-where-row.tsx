import { useEffect, useState } from 'react';
import {
  ui,
  type BiBuilderFieldMeta,
  type ConditionFieldOp,
  type ConditionPredicate,
  type StageOutcome,
  type TaskSystemState,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

/** Операторы сравнения для динамических полей BI-конструктора (`cf.*`, `ind.*`, `ancestor.*`). */
export const FILTER_OPS: readonly {
  value: ConditionFieldOp;
  label: string;
  needsValue: boolean;
}[] = [
  { value: 'eq', label: ui.reports.labels.filterOpEq, needsValue: true },
  { value: 'ne', label: ui.reports.labels.filterOpNe, needsValue: true },
  { value: 'contains', label: ui.reports.labels.filterOpContains, needsValue: true },
  { value: 'gt', label: ui.reports.labels.filterOpGt, needsValue: true },
  { value: 'gte', label: ui.reports.labels.filterOpGte, needsValue: true },
  { value: 'lt', label: ui.reports.labels.filterOpLt, needsValue: true },
  { value: 'lte', label: ui.reports.labels.filterOpLte, needsValue: true },
  { value: 'filled', label: ui.reports.labels.filterOpFilled, needsValue: false },
  { value: 'not_filled', label: ui.reports.labels.filterOpNotFilled, needsValue: false },
];

export const SYSTEM_STATES: readonly { value: TaskSystemState; label: string }[] = [
  { value: 'backlog', label: ui.automation.bands.backlog },
  { value: 'active', label: ui.automation.bands.active },
  { value: 'paused', label: ui.automation.bands.paused },
  { value: 'done', label: ui.automation.bands.done },
  { value: 'closed', label: ui.automation.bands.closed },
];

export const OUTCOMES: readonly { value: StageOutcome; label: string }[] = [
  { value: 'success', label: ui.automation.outcomeSuccess },
  { value: 'rejected', label: ui.automation.outcomeRejected },
  { value: 'cancelled', label: ui.automation.outcomeCancelled },
];

const NUMERIC_KINDS = new Set(['number', 'money', 'duration']);

/** Преобразует ввод пользователя в `number` для числовых/денежных/duration полей (пустая строка → `undefined`, #1616). */
export function coerceFieldInput(
  raw: string,
  meta: BiBuilderFieldMeta | undefined,
): string | number | undefined {
  if (meta && NUMERIC_KINDS.has(meta.valueKind)) {
    const trimmed = raw.trim().replace(',', '.');
    if (trimmed === '') return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return raw;
}

/** Проверяет, соответствует ли сырой текстовый буфер текущему числовому значению предиката. */
function numericDraftMatches(draft: string, value: unknown): boolean {
  const trimmed = draft.trim().replace(',', '.');
  if (trimmed === '') return value === undefined || value === null || value === '';
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && typeof value === 'number' && parsed === value;
}

/** Строка оператора и значения для динамического предиката (`kind: 'field'`). */
export function DynamicFieldPredicateRow({
  pred,
  fieldMeta,
  onChange,
}: {
  pred: Extract<ConditionPredicate, { kind: 'field' }>;
  fieldMeta: BiBuilderFieldMeta | undefined;
  onChange: (next: ConditionPredicate) => void;
}) {
  const opMeta = FILTER_OPS.find((o) => o.value === pred.op) ?? FILTER_OPS[0]!;
  const isNumeric = fieldMeta !== undefined && NUMERIC_KINDS.has(fieldMeta.valueKind);
  const externalText =
    typeof pred.value === 'string' || typeof pred.value === 'number' ? String(pred.value) : '';
  // Локальный строковый буфер для числовых полей: не теряет незавершённый дробный хвост ("1.0" → "1.05", #1616).
  const [numericDraft, setNumericDraft] = useState(externalText);

  useEffect(() => {
    if (!isNumeric) {
      setNumericDraft(externalText);
      return;
    }
    setNumericDraft((prev) => (numericDraftMatches(prev, pred.value) ? prev : externalText));
  }, [pred.field, pred.value, isNumeric, externalText]);

  return (
    <div className="flex items-center gap-1.5">
      <Select
        value={pred.op}
        onValueChange={(v) => {
          const op = v as ConditionFieldOp;
          const needsVal = op !== 'filled' && op !== 'not_filled';
          onChange({
            ...pred,
            op,
            value: needsVal ? (pred.value ?? (isNumeric ? 0 : '')) : undefined,
          });
        }}
      >
        <SelectTrigger className="h-8 w-32 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {FILTER_OPS.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {opMeta.needsValue ? (
        <Input
          type={isNumeric ? 'number' : 'text'}
          step={isNumeric ? 'any' : undefined}
          value={isNumeric ? numericDraft : externalText}
          placeholder={ui.reports.labels.filterValuePlaceholder}
          onChange={(e) => {
            const raw = e.target.value;
            if (isNumeric) {
              setNumericDraft(raw);
              const trimmed = raw.trim().replace(',', '.');
              if (trimmed === '') {
                onChange({ ...pred, value: undefined });
                return;
              }
              const parsed = Number(trimmed);
              if (Number.isFinite(parsed)) onChange({ ...pred, value: parsed });
              return;
            }
            onChange({ ...pred, value: raw });
          }}
          className="h-8 flex-1 text-xs"
        />
      ) : null}
    </div>
  );
}
