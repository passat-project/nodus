import { randomUUID } from 'node:crypto';
import type { NodeKind, NodeKindForm } from '@nodus/contracts';

/**
 * Рекурсивно заменяет строковые ссылки вида `ind.<oldId>` (и `{ind.<oldId>}`)
 * на новые UUID показателей внутри клонированной конфигурации действий и формулы заголовка.
 */
function remapIndicatorRefs(value: unknown, indIdMap: ReadonlyMap<string, string>): unknown {
  if (indIdMap.size === 0) return value;
  if (typeof value === 'string') {
    let next = value;
    for (const [oldId, newId] of indIdMap) {
      if (next.includes(oldId)) {
        next = next.split(oldId).join(newId);
      }
    }
    return next;
  }
  if (Array.isArray(value)) {
    return value.map((item) => remapIndicatorRefs(item, indIdMap));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = remapIndicatorRefs(entry, indIdMap);
    }
    return out;
  }
  return value;
}

/**
 * Клонирует конфигурацию вида папки при создании копией (`base.kind === 'copy'`):
 * перегенерирует UUID всех показателей (`ind.id`) и действий (`action.id`) и
 * обновляет ссылки `ind.<id>` внутри скопированных действий и `titleFormula`,
 * чтобы исключить межвидовые коллизии идентификаторов.
 */
export function cloneNodeKindConfigWithFreshIds(source: NodeKind): {
  form: NodeKindForm;
  indicators: NonNullable<NodeKind['indicators']>;
  actions: NonNullable<NodeKind['actions']>;
  titleFormula: NodeKind['titleFormula'];
} {
  const indIdMap = new Map<string, string>();
  const indicators = structuredClone(source.indicators ?? []).map((indicator) => {
    const nextId = randomUUID();
    indIdMap.set(indicator.id, nextId);
    return { ...indicator, id: nextId };
  });
  const actions = structuredClone(source.actions ?? []).map((action) => {
    const remapped = remapIndicatorRefs(action, indIdMap) as NonNullable<
      NodeKind['actions']
    >[number];
    return { ...remapped, id: randomUUID() };
  });
  const titleFormula =
    source.titleFormula != null
      ? (remapIndicatorRefs(
          structuredClone(source.titleFormula),
          indIdMap,
        ) as NodeKind['titleFormula'])
      : null;
  return {
    form: structuredClone(source.form),
    indicators,
    actions,
    titleFormula,
  };
}
