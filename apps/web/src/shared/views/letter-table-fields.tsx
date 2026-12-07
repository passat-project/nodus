import { useMemo } from 'react';
import type { LetterBox, LetterListItem } from '@nodus/contracts';

import { useCustomFieldDefinitions } from '../custom-fields/queries.js';
import type { DataTableField } from './data-table.js';
import { makeLetterTableFields, type LetterTypeGlyph } from './letter-table-system-fields.js';

export { ResponseDeadline, isResponseOverdue, theirReference } from './letter-table-cells.js';
export { makeLetterTableFields } from './letter-table-system-fields.js';

export function useLetterTableFields({
  counterpartyVisible = true,
  box,
  typeGlyphs,
  showClosedReason = false,
}: {
  counterpartyVisible?: boolean;
  box?: LetterBox;
  /** Значки типов писем (#463) — журнал передаёт карту из списка типов. */
  typeGlyphs?: ReadonlyMap<string, LetterTypeGlyph>;
  /** Показывать колонку «Причина закрытия» по умолчанию (#465). */
  showClosedReason?: boolean;
} = {}): DataTableField<LetterListItem>[] {
  const { data } = useCustomFieldDefinitions('letter');
  return useMemo(
    () =>
      makeLetterTableFields({
        counterpartyVisible,
        box,
        definitions: data,
        typeGlyphs,
        showClosedReason,
      }),
    [counterpartyVisible, box, data, typeGlyphs, showClosedReason],
  );
}
