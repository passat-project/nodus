import { Plus, Trash2 } from 'lucide-react';
import {
  ui,
  type BiBuilderFieldMeta,
  type BiBuilderQuery,
  type ConditionFieldOp,
  type ConditionPredicate,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

const FILTER_OPS: readonly { value: ConditionFieldOp; label: string; needsValue: boolean }[] = [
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

const isDynamicFieldKey = (key: string) =>
  key.startsWith('cf.') || key.startsWith('ind.') || key.startsWith('ancestor.');

/** Секция настройки фильтров виджета (`query.where` по полям `cf.*`, `ind.*`, `ancestor.*`). */
export function BuilderWhereSection({
  fields,
  where,
  onChangeWhere,
}: {
  fields: readonly BiBuilderFieldMeta[];
  where: BiBuilderQuery['where'];
  onChangeWhere: (next: BiBuilderQuery['where']) => void;
}) {
  const filterable = fields.filter((f) => f.filterable && isDynamicFieldKey(f.key));
  if (filterable.length === 0 && where.length === 0) return null;

  const addFilter = () => {
    const first = filterable[0];
    if (!first || where.length >= 10) return;
    onChangeWhere([...where, { kind: 'field', field: first.key as `cf.${string}`, op: 'filled' }]);
  };

  const updateAt = (idx: number, nextPred: ConditionPredicate) =>
    onChangeWhere(where.map((item, i) => (i === idx ? nextPred : item)));

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">
          {ui.reports.builder.filtersLabel}
        </span>
        {filterable.length > 0 && where.length < 10 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-xs"
            onClick={addFilter}
          >
            <Plus className="mr-1 size-3" />
            {ui.reports.builder.addFilter}
          </Button>
        ) : null}
      </div>
      {where.map((pred, idx) => {
        if (pred.kind !== 'field') return null;
        const opMeta = FILTER_OPS.find((o) => o.value === pred.op) ?? FILTER_OPS[0]!;
        return (
          <div key={idx} className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-2">
            <div className="flex items-center gap-1.5">
              <Select
                value={pred.field}
                onValueChange={(v) => updateAt(idx, { ...pred, field: v as typeof pred.field })}
              >
                <SelectTrigger className="h-8 flex-1 text-xs">
                  <SelectValue placeholder={ui.reports.labels.filterSelectField} />
                </SelectTrigger>
                <SelectContent position="popper">
                  {filterable.map((f) => (
                    <SelectItem key={f.key} value={f.key}>
                      {f.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={ui.reports.aria.removeRule}
                onClick={() => onChangeWhere(where.filter((_, i) => i !== idx))}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
            <div className="flex items-center gap-1.5">
              <Select
                value={pred.op}
                onValueChange={(v) => {
                  const op = v as ConditionFieldOp;
                  const needsVal = op !== 'filled' && op !== 'not_filled';
                  updateAt(idx, {
                    ...pred,
                    op,
                    value: needsVal ? (pred.value ?? '') : undefined,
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
                  value={
                    typeof pred.value === 'string' || typeof pred.value === 'number'
                      ? String(pred.value)
                      : ''
                  }
                  placeholder={ui.reports.labels.filterValuePlaceholder}
                  onChange={(e) => updateAt(idx, { ...pred, value: e.target.value })}
                  className="h-8 flex-1 text-xs"
                />
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
