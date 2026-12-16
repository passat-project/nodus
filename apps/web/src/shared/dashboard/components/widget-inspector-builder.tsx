import {
  biSortBySchema,
  ui,
  type BiBuilderQuery,
  type BiBuilderSchemaResponse,
  type BiEntity,
  type BiSortBy,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import {
  BUILDER_NONE_VALUE,
  BuilderColumnsSection,
  BuilderGroupingField,
  BuilderMeasuresSection,
} from './widget-inspector-builder-parts.js';
import { BuilderWhereSection } from './widget-inspector-builder-where.js';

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
  const dateFields = fields.filter((f) => f.valueKind === 'date');
  const groupFieldMeta = fields.find((f) => f.key === query.groupBy?.field);
  const seriesFieldMeta = fields.find((f) => f.key === query.seriesBy?.field);

  const availableEntities: readonly BiEntity[] = schema
    ? schema.entities.map((e) => e.entity)
    : [query.entity];

  const handleEntityChange = (entity: BiEntity) => {
    const firstReg = entity === 'registry_rows' ? schema?.registries[0]?.id : undefined;
    onChange({
      ...query,
      entity,
      registryId: firstReg,
      measures: [{ fn: 'count' }],
      groupBy: undefined,
      seriesBy: undefined,
      columns: undefined,
      dateField: undefined,
      where: [],
    });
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
            {availableEntities.map((entity) => (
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
            value={query.registryId ?? BUILDER_NONE_VALUE}
            onValueChange={(v) =>
              onChange({
                ...query,
                registryId: v === BUILDER_NONE_VALUE ? undefined : v,
                measures: [{ fn: 'count' }],
                groupBy: undefined,
                seriesBy: undefined,
                columns: undefined,
                dateField: undefined,
                where: [],
              })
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

      <BuilderMeasuresSection
        measures={query.measures}
        aggregatableFields={aggregatableFields}
        onChangeMeasures={(measures) => onChange({ ...query, measures })}
      />

      <BuilderGroupingField
        label={ui.reports.builder.groupByLabel}
        noneLabel={ui.reports.builder.noGroup}
        value={query.groupBy}
        fields={groupableFields}
        selectedFieldMeta={groupFieldMeta}
        onChange={(groupBy) => onChange({ ...query, groupBy })}
      />

      {showSeriesBy ? (
        <BuilderGroupingField
          label={ui.reports.builder.seriesByLabel}
          noneLabel={ui.reports.builder.noSeries}
          value={query.seriesBy}
          fields={groupableFields}
          selectedFieldMeta={seriesFieldMeta}
          onChange={(seriesBy) => onChange({ ...query, seriesBy })}
        />
      ) : null}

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
        <BuilderColumnsSection
          fields={fields}
          selectedColumns={query.columns ?? []}
          onChangeColumns={(columns) => onChange({ ...query, columns })}
        />
      ) : null}

      {dateFields.length > 0 ? (
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.reports.builder.dateFieldLabel}
          </label>
          <Select
            value={query.dateField ?? BUILDER_NONE_VALUE}
            onValueChange={(v) =>
              onChange({ ...query, dateField: v === BUILDER_NONE_VALUE ? undefined : v })
            }
          >
            <SelectTrigger className="h-8 w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={BUILDER_NONE_VALUE}>
                {ui.reports.builder.dateFieldDefault}
              </SelectItem>
              {dateFields.map((f) => (
                <SelectItem key={f.key} value={f.key}>
                  {f.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <BuilderWhereSection
        entity={query.entity}
        fields={fields}
        where={query.where}
        onChangeWhere={(where) => onChange({ ...query, where })}
      />
    </div>
  );
}
