import type { CustomFieldType, FormulaHostKind } from '@nodus/contracts';

import { FORMULA_LIMITS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { FormulaStateMap } from '../ports/formula-cells.port.js';
import type { FormulaEngine } from '../ports/formula-engine.port.js';
import { isEmptyMaterializedResult } from './formula-compute.js';
import { isSlotOverflowed } from './formula-context.helpers.js';
import type { FormulaContextCache, FormulaContextService } from './formula-context.service.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';
import type { FormulaValuesService } from './formula-values.service.js';

/** Формулы типа/вида на чтении (#632, Р6): считаются для записей без своей
 *  формулы (значение больше не подавляет — ячейка с формулой руками не
 *  пишется, решение владельца по #660); значения в БД не материализуются. */
export async function applyTypeFormulas(args: {
  hostKind: FormulaHostKind;
  hostIds: readonly string[];
  /** hostId → место (typeId/kindId): без формулы места хост не читается. */
  places?: ReadonlyMap<string, string | null>;
  /** Зритель запроса (invoker-rights для ВПР и ссылок в строках реестров #636). */
  actor?: ProjectActor;
  snapshot: FormulaRegistrySnapshot;
  ownByHost: ReadonlyMap<string, readonly string[]>;
  result: FormulaStateMap;
  tx?: TransactionClient;
  cache: FormulaContextCache;
  context: FormulaContextService;
  engine: FormulaEngine;
  values: FormulaValuesService;
}): Promise<void> {
  const {
    hostKind,
    hostIds,
    places,
    actor,
    snapshot,
    ownByHost,
    result,
    tx,
    cache,
    context,
    engine,
    values,
  } = args;
  // Нет ни одной формулы типа/вида на портале — не читаем хосты вовсе:
  // список не платит N+1 за фичу, которой ещё не пользуются.
  if (snapshot.bindingFormulas.size === 0) return;

  // Отсекаем хосты без формул места и при отсутствии tx прогреваем записи
  // ограниченными параллельными батчами (#1431), снимая последовательный N+1.
  const relevantHostIds = hostIds.filter((hostId) => {
    if (!places) return true;
    const place = places.get(hostId);
    return Boolean(place && (snapshot.bindingFormulas.get(place) ?? []).length > 0);
  });
  if (relevantHostIds.length === 0) return;
  const loadedHosts: Awaited<ReturnType<typeof context.record>>[] = [];
  if (!tx && relevantHostIds.length > 1) {
    const PREFETCH_CONCURRENCY = 8;
    for (let index = 0; index < relevantHostIds.length; index += PREFETCH_CONCURRENCY) {
      const batch = await Promise.all(
        relevantHostIds
          .slice(index, index + PREFETCH_CONCURRENCY)
          .map((hostId) => context.record(hostKind, hostId, actor, undefined, cache, true)),
      );
      loadedHosts.push(...batch);
    }
  } else {
    for (const hostId of relevantHostIds) {
      loadedHosts.push(await context.record(hostKind, hostId, actor, tx, cache, true));
    }
  }
  // Единый батч-прогрев профилей сотрудников по всей странице списка (убирает N+1, #1808).
  const presentHosts = loadedHosts.filter(
    (h): h is NonNullable<typeof h> => h !== null && Boolean(h.placeId),
  );
  if (presentHosts.length > 0 && typeof context.prefetchEmployees === 'function') {
    await context.prefetchEmployees({
      hosts: presentHosts,
      snapshot,
      ownByHost,
      actor,
      tx,
      cache,
    });
  }

  for (const hostId of relevantHostIds) {
    const host = await context.record(hostKind, hostId, actor, tx, cache, true);
    if (!host?.placeId) continue;
    const slots = snapshot.bindingFormulas.get(host.placeId) ?? [];
    if (slots.length === 0) continue;
    const own = new Set(ownByHost.get(hostId) ?? []);
    // Своя формула ячейки сильнее формулы типа (Р1); значения-подавления нет —
    // формульная ячейка руками не пишется (решение владельца по #660).
    const pending = slots.filter((slot) => !own.has(slot.definitionId));
    if (pending.length === 0) continue;
    const state = result.get(hostId) ?? { values: {}, formulas: {} };
    const evaluate = pending;
    const ctx = await context.build(
      { hostKind, hostId, asts: evaluate.map((slot) => slot.ast), snapshot, actor },
      tx,
      cache,
    );
    if (!ctx) continue;
    for (const slot of evaluate) {
      const definition = snapshot.byId.get(slot.definitionId);
      const evaluation = engine.evaluate(slot.ast, ctx.resolver);
      // BIZ-12: ошибка `selection_limit` ставится только тем слотам, чьи зависимости
      // используют переполнившуюся выборку (остальные формулы карточки не ломаются).
      const slotOverflowed =
        ctx.overflowedSources && typeof engine.extractDeps === 'function'
          ? isSlotOverflowed(engine.extractDeps(slot.ast), ctx.overflowedSources)
          : ctx.overflowed;
      if (slotOverflowed) {
        state.formulas[slot.definitionId] = {
          origin: 'type',
          error: {
            code: 'selection_limit',
            message: `aggregate selection exceeds ${FORMULA_LIMITS.selection} records`,
          },
        };
        continue;
      }
      if (evaluation.error) {
        state.formulas[slot.definitionId] = { origin: 'type', error: evaluation.error };
        continue;
      }
      state.formulas[slot.definitionId] = { origin: 'type' };
      if (!definition) continue;
      const materialized = await values.materialize(
        {
          type: definition.type as CustomFieldType,
          settings: (definition.settings ?? {}) as never,
        },
        evaluation.value,
        tx,
        cache,
      );
      if (materialized !== null) {
        state.values[slot.definitionId] = materialized;
      } else if (evaluation.value !== null) {
        // Грамматически пустой результат (`false` в `bool`, пустая/пробельная строка
        // в `text`/`long_text`/`link`) — честное пустое значение без `type_mismatch` (#1919).
        if (isEmptyMaterializedResult(definition.type as CustomFieldType, evaluation.value)) {
          continue;
        }
        // Непустой результат, не влезающий в тип поля (устаревший вариант
        // справочника/валюта): ошибка видна в ячейке, а не тихая пустота (Р13).
        state.formulas[slot.definitionId] = {
          origin: 'type',
          error: {
            code: 'type_mismatch',
            message: `formula result does not fit ${definition.type}`,
          },
        };
      }
    }
    result.set(hostId, state);
  }
}
