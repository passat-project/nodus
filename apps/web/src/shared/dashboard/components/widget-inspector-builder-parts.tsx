import { Plus, Trash2 } from 'lucide-react';
import {
  biAggregationFnSchema,
  biDateBucketSchema,
  ui,
  type BiAggregationFn,
  type BiBuilderFieldMeta,
  type BiBuilderQuery,
  type BiDateBucket,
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

export const BUILDER_NONE_VALUE = '__none__';

/** Секция настройки мер (1..3 агрегируемых показателя) в BI-конструкторе. */
export function BuilderMeasuresSection({
  measures,
  aggregatableFields,
  onChangeMeasures,
}: {
  measures: BiBuilderQuery['measures'];
  aggregatableFields: readonly BiBuilderFieldMeta[];
  onChangeMeasures: (next: BiBuilderQuery['measures']) => void;
}) {
  const updateMeasure = (idx: number, patch: Partial<BiBuilderQuery['measures'][number]>) => {
    const next = measures.map((m, i) => (i === idx ? { ...m, ...patch } : m));
    onChangeMeasures(next);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">
          {ui.reports.builder.measuresLabel}
        </span>
        {measures.length < 3 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-xs"
            onClick={() => onChangeMeasures([...measures, { fn: 'count' }])}
          >
            <Plus className="mr-1 size-3" />
            {ui.reports.builder.addMeasure}
          </Button>
        ) : null}
      </div>
      {measures.map((measure, idx) => (
        <div key={idx} className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-2">
          <div className="flex items-center gap-1.5">
            <Select
              value={measure.fn}
              onValueChange={(v) => updateMeasure(idx, { fn: v as BiAggregationFn })}
            >
              <SelectTrigger className="h-8 flex-1 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {biAggregationFnSchema.options.map((fn) => (
                  <SelectItem key={fn} value={fn}>
                    {ui.reports.builder.aggregations[fn]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {measures.length > 1 ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={ui.reports.aria.removeMeasure}
                onClick={() => onChangeMeasures(measures.filter((_, i) => i !== idx))}
              >
                <Trash2 className="size-4" />
              </Button>
            ) : null}
          </div>
          {measure.fn !== 'count' ? (
            <Select
              value={measure.field ?? BUILDER_NONE_VALUE}
              onValueChange={(v) =>
                updateMeasure(idx, { field: v === BUILDER_NONE_VALUE ? undefined : v })
              }
            >
              <SelectTrigger className="h-8 w-full text-xs">
                <SelectValue placeholder={ui.reports.builder.measureFieldLabel} />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value={BUILDER_NONE_VALUE}>—</SelectItem>
                {aggregatableFields.map((f) => (
                  <SelectItem key={f.key} value={f.key}>
                    {f.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <Input
            value={measure.label ?? ''}
            placeholder={ui.reports.builder.measureLabelPlaceholder}
            onChange={(e) => updateMeasure(idx, { label: e.target.value || undefined })}
            className="h-8 text-xs"
          />
        </div>
      ))}
    </div>
  );
}

/** Секция выбора разреза группировки (`groupBy` или `seriesBy`) с шагом дат. */
export function BuilderGroupingField({
  label,
  noneLabel,
  value,
  fields,
  selectedFieldMeta,
  onChange,
}: {
  label: string;
  noneLabel: string;
  value: BiBuilderQuery['groupBy'];
  fields: readonly BiBuilderFieldMeta[];
  selectedFieldMeta: BiBuilderFieldMeta | undefined;
  onChange: (next: BiBuilderQuery['groupBy']) => void;
}) {
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      <Select
        value={value?.field ?? BUILDER_NONE_VALUE}
        onValueChange={(v) => onChange(v === BUILDER_NONE_VALUE ? undefined : { field: v })}
      >
        <SelectTrigger className="w-full" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value={BUILDER_NONE_VALUE}>{noneLabel}</SelectItem>
          {fields.map((f) => (
            <SelectItem key={f.key} value={f.key}>
              {f.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {selectedFieldMeta?.valueKind === 'date' && value ? (
        <Select
          value={value.dateBucket ?? 'month'}
          onValueChange={(v) => onChange({ ...value, dateBucket: v as BiDateBucket })}
        >
          <SelectTrigger className="h-8 w-full text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {biDateBucketSchema.options.map((b) => (
              <SelectItem key={b} value={b}>
                {ui.reports.builder.dateBuckets[b]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
}

/** Секция выбора видимых колонок для табличных виджетов конструктора. */
export function BuilderColumnsSection({
  fields,
  selectedColumns,
  onChangeColumns,
}: {
  fields: readonly BiBuilderFieldMeta[];
  selectedColumns: readonly string[];
  onChangeColumns: (next: string[]) => void;
}) {
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-muted-foreground">
        {ui.reports.builder.columnsLabel}
      </label>
      <div className="flex flex-wrap gap-1">
        {fields.slice(0, 12).map((f) => {
          const selected = selectedColumns.includes(f.key);
          return (
            <button
              key={f.key}
              type="button"
              onClick={() => {
                const next = selected
                  ? selectedColumns.filter((c) => c !== f.key)
                  : [...selectedColumns, f.key].slice(0, 10);
                onChangeColumns(next);
              }}
              className={
                selected
                  ? 'rounded-md border border-primary bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary'
                  : 'rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground'
              }
            >
              {f.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
