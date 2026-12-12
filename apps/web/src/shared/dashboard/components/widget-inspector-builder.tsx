import { Plus, Trash2 } from 'lucide-react';
import {
  biAggregationFnSchema,
  biDateBucketSchema,
  biEntitySchema,
  biSortBySchema,
  ui,
  type BiAggregationFn,
  type BiBuilderQuery,
  type BiBuilderSchemaResponse,
  type BiDateBucket,
  type BiEntity,
  type BiSortBy,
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

const NONE_VALUE = '__none__';

interface WidgetInspectorBuilderProps {
  query: BiBuilderQuery;
  schema: BiBuilderSchemaResponse | undefined;
  /** Показывать ли выбор второго разреза (`seriesBy`, нужен для Pivot и многосерийных графиков). */
  showSeriesBy?: boolean;
  /** Показывать ли выбор колонок (нужен для `table`). */
  showColumns?: boolean;
  onChange: (next: BiBuilderQuery) => void;
}

/**
 * Инспектор No-Code BI-конструктора запросов (#1466):
 * выбор сущности (12 доменов), реестра, 1..3 мер (расчёт + поле), оси группировки
 * с шагом даты, второго разреза и сортировки с адаптацией под тип виджета (C11).
 */
export function WidgetInspectorBuilder({
  query,
  schema,
  showSeriesBy = true,
  showColumns = false,
  onChange,
}: WidgetInspectorBuilderProps) {
  const entityMeta = schema?.entities.find((e) => e.entity === query.entity);
  const selectedRegistry =
    query.entity === 'registry_rows'
      ? schema?.registries.find((r) => r.id === query.registryId)
      : undefined;
  const fields =
    query.entity === 'registry_rows'
      ? (selectedRegistry?.fields ?? entityMeta?.fields ?? [])
      : (entityMeta?.fields ?? []);

  const groupableFields = fields.filter((f) => f.groupable);
  const aggregatableFields = fields.filter((f) => f.aggregatable);
  const groupFieldMeta = fields.find((f) => f.key === query.groupBy?.field);
  const seriesFieldMeta = fields.find((f) => f.key === query.seriesBy?.field);

  const handleEntityChange = (entity: BiEntity) => {
    const firstReg = entity === 'registry_rows' ? schema?.registries[0]?.id : undefined;
    onChange({
      ...query,
      entity,
      registryId: firstReg,
      measures: [{ fn: 'count' }],
      groupBy: undefined,
      seriesBy: undefined,
    });
  };

  const updateMeasure = (idx: number, patch: Partial<BiBuilderQuery['measures'][number]>) => {
    const next = query.measures.map((m, i) => (i === idx ? { ...m, ...patch } : m));
    onChange({ ...query, measures: next });
  };

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">
          {ui.reports.builder.entityLabel}
        </label>
        <Select value={query.entity} onValueChange={(v) => handleEntityChange(v as BiEntity)}>
          <SelectTrigger className="w-full" aria-label={ui.reports.builder.entityLabel}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {biEntitySchema.options.map((entity) => (
              <SelectItem key={entity} value={entity}>
                {ui.reports.builder.entities[entity]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {query.entity === 'registry_rows' && schema && schema.registries.length > 0 ? (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.reports.builder.registryLabel}
          </label>
          <Select
            value={query.registryId ?? NONE_VALUE}
            onValueChange={(v) =>
              onChange({ ...query, registryId: v === NONE_VALUE ? undefined : v })
            }
          >
            <SelectTrigger className="w-full" aria-label={ui.reports.builder.registryLabel}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {schema.registries.map((reg) => (
                <SelectItem key={reg.id} value={reg.id}>
                  {reg.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {/* Меры (1..3 показателя) */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-muted-foreground">
            {ui.reports.builder.measuresLabel}
          </span>
          {query.measures.length < 3 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs"
              onClick={() => onChange({ ...query, measures: [...query.measures, { fn: 'count' }] })}
            >
              <Plus className="mr-1 size-3" />
              {ui.reports.builder.addMeasure}
            </Button>
          ) : null}
        </div>
        {query.measures.map((measure, idx) => (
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
              {query.measures.length > 1 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={ui.reports.aria.removeMeasure}
                  onClick={() =>
                    onChange({ ...query, measures: query.measures.filter((_, i) => i !== idx) })
                  }
                >
                  <Trash2 className="size-4" />
                </Button>
              ) : null}
            </div>
            {measure.fn !== 'count' ? (
              <Select
                value={measure.field ?? NONE_VALUE}
                onValueChange={(v) =>
                  updateMeasure(idx, { field: v === NONE_VALUE ? undefined : v })
                }
              >
                <SelectTrigger className="h-8 w-full text-xs">
                  <SelectValue placeholder={ui.reports.builder.measureFieldLabel} />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value={NONE_VALUE}>—</SelectItem>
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

      {/* Ось группировки (`groupBy`) */}
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">
          {ui.reports.builder.groupByLabel}
        </label>
        <Select
          value={query.groupBy?.field ?? NONE_VALUE}
          onValueChange={(v) =>
            onChange({
              ...query,
              groupBy: v === NONE_VALUE ? undefined : { field: v },
            })
          }
        >
          <SelectTrigger className="w-full" aria-label={ui.reports.builder.groupByLabel}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value={NONE_VALUE}>{ui.reports.builder.noGroup}</SelectItem>
            {groupableFields.map((f) => (
              <SelectItem key={f.key} value={f.key}>
                {f.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {groupFieldMeta?.valueKind === 'date' && query.groupBy ? (
          <Select
            value={query.groupBy.dateBucket ?? 'month'}
            onValueChange={(v) =>
              onChange({
                ...query,
                groupBy: { ...query.groupBy!, dateBucket: v as BiDateBucket },
              })
            }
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

      {/* Второй разрез (`seriesBy`) */}
      {showSeriesBy ? (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.reports.builder.seriesByLabel}
          </label>
          <Select
            value={query.seriesBy?.field ?? NONE_VALUE}
            onValueChange={(v) =>
              onChange({
                ...query,
                seriesBy: v === NONE_VALUE ? undefined : { field: v },
              })
            }
          >
            <SelectTrigger className="w-full" aria-label={ui.reports.builder.seriesByLabel}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={NONE_VALUE}>{ui.reports.builder.noSeries}</SelectItem>
              {groupableFields.map((f) => (
                <SelectItem key={f.key} value={f.key}>
                  {f.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {seriesFieldMeta?.valueKind === 'date' && query.seriesBy ? (
            <Select
              value={query.seriesBy.dateBucket ?? 'month'}
              onValueChange={(v) =>
                onChange({
                  ...query,
                  seriesBy: { ...query.seriesBy!, dateBucket: v as BiDateBucket },
                })
              }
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
      ) : null}

      {/* Сортировка и лимит */}
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">{ui.reports.builder.sortByLabel}</label>
          <Select
            value={query.sortBy}
            onValueChange={(v) => onChange({ ...query, sortBy: v as BiSortBy })}
          >
            <SelectTrigger className="h-8 w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {biSortBySchema.options.map((s) => (
                <SelectItem key={s} value={s}>
                  {ui.reports.builder.sortOptions[s]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">
            {ui.home.dashboard.inspector.fieldLimit}
          </label>
          <Input
            type="number"
            min={3}
            max={50}
            value={query.limit}
            onChange={(e) =>
              onChange({ ...query, limit: Math.max(3, Math.min(50, Number(e.target.value) || 12)) })
            }
            className="h-8 text-xs"
          />
        </div>
      </div>

      {showColumns && fields.length > 0 ? (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.reports.builder.columnsLabel}
          </label>
          <div className="flex flex-wrap gap-1">
            {fields.slice(0, 12).map((f) => {
              const selected = (query.columns ?? []).includes(f.key);
              return (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => {
                    const current = query.columns ?? [];
                    const next = selected
                      ? current.filter((c) => c !== f.key)
                      : [...current, f.key].slice(0, 10);
                    onChange({ ...query, columns: next });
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
      ) : null}
    </div>
  );
}
