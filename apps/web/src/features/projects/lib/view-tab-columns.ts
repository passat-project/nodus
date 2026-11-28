/**
 * Стартовый состав колонок вкладки-списка по сохранённому виду (#435):
 * сначала колонки вида в его порядке (видимые), за ними остальные (скрытые).
 * `null` — колонки ПО УМОЛЧАНИЮ: у вида нет колонок (новый список — окно их
 * не спрашивает) или ни одной из них больше нет в таблице. Иначе все колонки
 * скрывались, и таблица показывала пустые кликабельные строки (#1076).
 */
export function startColumnsOf(
  columns: readonly { field: string }[],
  fields: readonly { id: string }[],
): { id: string; visible: boolean }[] | null {
  const known = new Set(fields.map((field) => field.id));
  if (!columns.some((column) => known.has(column.field))) return null;
  const visible = new Set(columns.map((column) => column.field));
  const ordered = [
    ...columns.flatMap((column) => (known.has(column.field) ? [column.field] : [])),
    ...fields.map((field) => field.id).filter((id) => !visible.has(id)),
  ];
  return ordered.map((id) => ({ id, visible: visible.has(id) }));
}
