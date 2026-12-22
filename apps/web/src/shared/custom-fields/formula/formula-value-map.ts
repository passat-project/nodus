import type { CustomFieldDefinition, CustomFieldValue, MoneyValue } from '@nodus/contracts';
import { isMultipleCustomField } from '@nodus/contracts';
import type { FormulaValue } from '@nodus/formula-engine';

import { itemById } from '../../mocks/data/dictionaries.js';

/** Значение атрибута в языке формул (#632, Р7): перечисления — КОД варианта
 *  (короткая марка «КЖ»; без кода — подпись), множественные списки и ссылки —
 *  массив кодов или идентификаторов, одиночные ссылки — id. */
const EMPTY_DASH = /^[\s\u2010-\u2015\u2212-]+$/;

export function toFormulaValue(
  definition: CustomFieldDefinition,
  value: CustomFieldValue,
): FormulaValue {
  if (isMultipleCustomField(definition)) {
    const ids = Array.isArray(value) ? value : [String(value)];
    if (definition.type === 'enum') {
      return ids.map((id) => {
        const item = itemById(id);
        return item ? (item.code ?? item.name) : id;
      });
    }
    return ids.map(String);
  }
  switch (definition.type) {
    case 'enum': {
      const item = itemById(String(value));
      const text = item ? (item.code ?? item.name) : String(value);
      return EMPTY_DASH.test(text) ? null : text;
    }
    case 'money':
      return value as MoneyValue;
    case 'bool':
      return Boolean(value);
    case 'number':
    case 'duration':
      return typeof value === 'number' ? value : Number(value);
    default: {
      const text = String(value);
      return EMPTY_DASH.test(text) ? null : text;
    }
  }
}
