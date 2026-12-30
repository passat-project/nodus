import type { CustomFieldDefinition, CustomFieldValue } from '@nodus/contracts';
import { formatDurationMinutes, readCustomFieldValue } from '@nodus/contracts';

import type { ListCfDef } from './list-ext-sql.js';

/**
 * Значение атрибута в выгрузке CSV (#435): человекочитаемо — ссылки по именам
 * (резолвер передаёт вызывающий: имена уже проверены на видимость актора),
 * массивы через запятую, деньги — суммой. Чистая функция над сырым JSONB.
 */

export interface CfFormatLabels {
  true: string;
  false: string;
}

/** Значение → ячейка CSV (string | number | null). `refs` — id → имя. */
export function formatCfValue(
  def: Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>,
  raw: unknown,
  refs: ReadonlyMap<string, string | null>,
  labels: CfFormatLabels,
): string | number | null {
  if (raw === null || raw === undefined) return null;
  switch (def.type) {
    case 'number':
      return typeof raw === 'number' ? raw : readable(raw, refs, labels);
    case 'duration':
      return typeof raw === 'number' ? formatDurationMinutes(raw) : readable(raw, refs, labels);
    case 'money': {
      // Валюта в CSV не печатается (единая валюта портала); сумма — числом
      // (включая 0 — без превращения нуля в null).
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
      const rawAmount = (raw as { amount?: unknown }).amount;
      if (rawAmount === null || rawAmount === undefined || rawAmount === '') return null;
      const amount = Number(rawAmount);
      return Number.isFinite(amount) ? amount : null;
    }
    case 'bool':
      return raw === true ? labels.true : labels.false;
    case 'enum':
    case 'user':
    case 'department':
    case 'project':
    case 'counterparty':
    case 'task':
    case 'letter':
    case 'node':
    case 'registry_row': {
      // Толерантное чтение (#1748): одиночный и множественный режим всех 9 типов.
      if (Array.isArray(raw) || def.settings.multiple === true) {
        const value = readCustomFieldValue(def as ListCfDef, raw);
        const items = Array.isArray(value) ? value : value !== undefined ? [value] : [];
        const names = items
          .map((item) => nameOf(item, refs))
          .filter((n): n is string => n !== null);
        return names.length > 0 ? names.join(', ') : null;
      }
      return nameOf(raw, refs);
    }
    default:
      return readable(raw, refs, labels);
  }
}

function nameOf(raw: unknown, refs: ReadonlyMap<string, string | null>): string | null {
  if (typeof raw !== 'string') return null;
  return refs.get(raw) ?? null;
}

function readable(
  raw: unknown,
  refs: ReadonlyMap<string, string | null>,
  labels: CfFormatLabels,
): string | number | null {
  if (typeof raw === 'string' || typeof raw === 'number') return raw;
  if (typeof raw === 'boolean') return raw ? labels.true : labels.false;
  if (Array.isArray(raw)) {
    const names = raw
      .map((item) => (typeof item === 'string' ? (refs.get(item) ?? item) : String(item)))
      .filter((item) => item !== '');
    return names.length > 0 ? names.join(', ') : null;
  }
  void labels;
  return null;
}

/** Значения атрибутов строки (JSONB) — плоская карта по id определения. */
export type CfValuesRow = Record<string, CustomFieldValue | undefined>;
