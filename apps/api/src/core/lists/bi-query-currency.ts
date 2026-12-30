import type { BiBuilderQuery } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../database/transaction-runner.js';

/** Регулярка UUID для распознавания ссылок на элементы справочника валют `dictionary_items`. */
const CURRENCY_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Регулярка UUID для безопасного каста внутри PostgreSQL. */
const CURRENCY_UUID_PG_RE =
  '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

/** Числовые функции агрегации, для которых смешение разных валют искажает результат (#2040). */
const MONEY_AGG_FNS = new Set<BiBuilderQuery['measures'][number]['fn']>([
  'sum',
  'avg',
  'min',
  'max',
]);

/** Итог анализа валют по результатам одного BI-запроса. */
export interface BiCurrencySummary {
  warning?: 'mixed_currencies';
  unit?: string;
}

/** Проверяет, что мера агрегирует денежное поле и требует контроля валют. */
export function isMoneyAggregation(
  fn: BiBuilderQuery['measures'][number]['fn'],
  currencyExpr?: Prisma.Sql,
): currencyExpr is Prisma.Sql {
  return Boolean(currencyExpr && MONEY_AGG_FNS.has(fn));
}

/**
 * SQL-выражение кода валюты (`BYN`, `USD`, …) по `currencyId`:
 * для UUID резолвит `code` (или `name`) из `dictionary_items`, для строкового кода возвращает как есть.
 */
export function currencyCodeSql(currExpr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE WHEN (${currExpr}) ~ ${CURRENCY_UUID_PG_RE} THEN COALESCE((SELECT COALESCE(NULLIF(btrim(di."code"), ''), di."name") FROM "dictionary_items" di WHERE di."id" = (${currExpr})::uuid), (${currExpr})) ELSE (${currExpr}) END)`;
}

/** Возвращает SQL-фрагмент `ARRAY_AGG(DISTINCT ...)` для сбора валют внутри агрегирующего запроса. */
export function currencyAggColumnSql(currExpr: Prisma.Sql, alias = '_currencies'): Prisma.Sql {
  return Prisma.sql`ARRAY_AGG(DISTINCT (${currExpr})) FILTER (WHERE (${currExpr}) IS NOT NULL) AS ${Prisma.raw(`"${alias}"`)}`;
}

/**
 * Возвращает `CROSS JOIN`-подзапрос поверх CTE `grouped` для объединения валют по ВСЕМ группам
 * до `LIMIT`, чтобы `ORDER BY ... LIMIT` не отрезал группы в более дорогой валюте (#2040).
 */
export function allCurrenciesCrossJoinSql(aliases: readonly string[]): Prisma.Sql {
  const concatExpr = Prisma.join(
    aliases.map((a) => Prisma.sql`COALESCE(grouped.${Prisma.raw(`"${a}"`)}, ARRAY[]::text[])`),
    ' || ',
  );
  return Prisma.sql`CROSS JOIN (SELECT ARRAY_AGG(DISTINCT c) AS "_all_currencies" FROM grouped, LATERAL unnest(${concatExpr}) AS c) cur`;
}

/** Извлекает все сырые идентификаторы/коды валют из колонок `_currencies*` и `_all_currencies` результата SQL. */
export function extractCurrencyIds(rows: readonly Record<string, unknown>[]): string[] {
  const out: string[] = [];
  for (const row of rows) {
    for (const [key, val] of Object.entries(row)) {
      if ((!key.startsWith('_currencies') && key !== '_all_currencies') || val == null) continue;
      if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === 'string' && item.trim()) out.push(item.trim());
        }
      } else if (typeof val === 'string' && val.trim()) {
        const trimmed = val.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          for (const part of trimmed.slice(1, -1).split(',')) {
            const clean = part.replace(/^"|"$/g, '').trim();
            if (clean && clean !== 'NULL') out.push(clean);
          }
        } else {
          out.push(trimmed);
        }
      }
    }
  }
  return out;
}

/**
 * По собранным идентификаторам валют определяет итог для виджета (#2040):
 * - ≥ 2 разных валюты → `{ warning: 'mixed_currencies' }` (единый `unit` не ставим);
 * - ровно 1 валюта → резолвит код (`BYN`/`USD`) из `dictionary_items` (1 lookup по PK) в `{ unit }`;
 * - 0 валют → `{}`.
 */
export async function resolveBiCurrencySummary(
  tx: TransactionClient,
  rawIds: readonly string[],
): Promise<BiCurrencySummary> {
  const unique = new Set<string>();
  for (const id of rawIds) {
    const trimmed = id.trim();
    if (trimmed) unique.add(trimmed);
  }
  if (unique.size > 1) return { warning: 'mixed_currencies' };
  if (unique.size === 0) return {};

  const single = [...unique][0]!;
  if (!CURRENCY_UUID_RE.test(single)) return { unit: single };

  const found = await tx.$queryRaw<{ code: string | null }[]>`
    SELECT COALESCE(NULLIF(btrim("code"), ''), "name") AS code
    FROM "dictionary_items"
    WHERE "id" = ${single}::uuid
    LIMIT 1
  `;
  const code = found[0]?.code?.trim();
  return code ? { unit: code } : {};
}
