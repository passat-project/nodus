import { SystemDictionary, ui, type CustomFieldDefinition } from '@nodus/contracts';

import { CustomFieldValueView, refsById } from '../../../../shared/custom-fields/value-view.js';
import { useDictionaryItems } from '../../../../shared/dictionaries/queries.js';
import { plural } from '../../../../shared/lib/format.js';
import { useRegistries } from '../../../../shared/registries/api/registries-api.js';
import { monoCell } from '../../../../shared/ui/person-cell.js';

/**
 * Ячейки колонок «Настройки» и «Значение по умолчанию» таблицы атрибутов (#631, #1749).
 * Вынесены из `field-columns.tsx` для соблюдения лимита строк файла (I5).
 */

const muted = 'truncate text-sm text-muted-foreground';

/** Заглушка загрузки ячейки справочника. */
function CellLoading() {
  return <span className={muted}>…</span>;
}

/** Варианты списка в ячейке «Настройки»: короткий — подписями, длинный — счётчиком. */
function OptionsSummary({ code }: { code: string }) {
  const { data: items = [], isLoading } = useDictionaryItems(code);
  if (isLoading) return <CellLoading />;
  if (items.length === 0) return <span className={muted}>—</span>;
  const count = `${items.length} ${plural(items.length, ui.customFields.cells.options)}`;
  if (items.length > 4) {
    return (
      <span className="truncate text-sm text-secondary-foreground tabular-nums" title={count}>
        {count}
      </span>
    );
  }
  return (
    <span
      className="truncate text-sm text-secondary-foreground"
      title={items.map((i) => i.name).join(', ')}
    >
      {items.map((item) => item.name).join(', ')}
    </span>
  );
}

/** Название валюты для поля типа «Деньги». */
function CurrencyName({ id }: { id: string | null | undefined }) {
  const { data: items = [] } = useDictionaryItems(SystemDictionary.CURRENCY);
  const name = items.find((item) => item.id === id)?.name;
  return <span className={monoCell}>{name ?? '—'}</span>;
}

/** Название целевого реестра для атрибута типа «Строка реестра». */
function RegistryName({ id }: { id: string | null | undefined }) {
  const { data: registries = [] } = useRegistries({ includeArchived: true, enabled: Boolean(id) });
  const name = registries.find((reg) => reg.id === id)?.name;
  return <span className="truncate text-sm text-secondary-foreground">{name ?? '—'}</span>;
}

/** Ячейка колонки «Настройки» с индикатором встроенного фильтра (#1749). */
export function SettingsCell({ definition }: { definition: CustomFieldDefinition }) {
  const hasFilter = (definition.settings.filterTree?.items.length ?? 0) > 0;
  const filterBadge = hasFilter ? (
    <span className="inline-flex h-5 shrink-0 items-center rounded bg-primary/10 px-1.5 text-label-xs font-medium text-primary">
      <span className="optical-center">{ui.customFields.dialog.filterColumnBadge}</span>
    </span>
  ) : null;

  if (definition.dictionary && definition.type === 'enum') {
    return <OptionsSummary code={definition.dictionary.code} />;
  }
  if (definition.type === 'number') {
    return (
      <span className={muted}>
        {ui.customFields.cells.precision}{' '}
        <span className="font-mono tabular-nums">{definition.settings.precision ?? 0}</span>
      </span>
    );
  }
  if (definition.type === 'money') return <CurrencyName id={definition.settings.currencyId} />;
  if (definition.type === 'registry_row') {
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <RegistryName id={definition.settings.registryId} />
        {filterBadge}
      </span>
    );
  }
  if (filterBadge) return filterBadge;
  return <span className={muted}>—</span>;
}

/** Ячейка колонки «Значение по умолчанию». */
export function DefaultCell({ definition }: { definition: CustomFieldDefinition }) {
  const value = definition.defaultValue;
  if (value === null) return <span className={muted}>—</span>;
  if (value.kind === 'author_department') {
    return <span className="truncate text-sm">{ui.customFields.cells.authorDepartment}</span>;
  }
  return (
    <span className="flex min-w-0 truncate text-sm">
      <CustomFieldValueView
        definition={definition}
        value={value.value}
        refs={refsById(definition.defaultRefs)}
        compact
        interactive={false}
      />
    </span>
  );
}
