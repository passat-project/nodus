import { Logger } from '@nestjs/common';
import { customFieldIdOfKey } from '@nodus/contracts';

/** Логгер пропуска удалённых атрибутов в шаге записи полей (BIZ-14). */
const stepWriteLogger = new Logger('StepWriteValues');

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { StepFieldValues } from '../../../../core/ports/workflow-step-target.port.js';
import type { CustomFieldRegistry } from '../../../custom-fields/ports/custom-field-registry.port.js';
import { formulaHostFromSnapshot } from '../../../custom-fields/ports/condition-records.port.js';
import type { FormulaCells } from '../../../custom-fields/ports/formula-cells.port.js';
import { companyDate, companyDayEnd } from '../../../../core/time/company-time.js';
import {
  NIL_ACTOR_ID,
  isDeadline,
  isIsoDate,
  isLetterSystemField,
  isPriority,
} from './step-field-values.js';
import type { StepFieldWrite } from '@nodus/contracts';
import type { StepRunContext } from './step-runner.service.js';

/** Зависимости расчёта значений шага: атрибуты, формулы и отказ шага. */
export interface StepWriteValuesDeps {
  registry: CustomFieldRegistry;
  cells: FormulaCells;
  fail: (reason: 'formula_error' | 'field_invalid') => Promise<Error>;
}

/**
 * Значения записи шага «Изменить поля» / окна перевода / шаблона (#634,
 * #436, #463): готовое значение, формула по записи-хозяину или «нажавший».
 * Системные поля проверяются здесь: формула могла дать негодный тип, а
 * писать негодное в окно/писатель нельзя (аудит безопасности #634).
 */
export async function stepWriteValues(
  deps: StepWriteValuesDeps,
  tx: TransactionClient,
  writes: readonly StepFieldWrite[],
  ctx: Pick<
    StepRunContext,
    'host' | 'triggerHost' | 'state' | 'actor' | 'trustHost' | 'sharedCache'
  >,
): Promise<StepFieldValues> {
  if (writes.length === 0) return {};
  // Переиспользуем кэш определений атрибутов на уровне транзакции запуска шагов (без N+1 в for_each).
  let definitions = ctx.sharedCache?.defs;
  if (!definitions) {
    definitions = new Map(
      (await deps.registry.definitions({}, tx)).map((definition) => [definition.id, definition]),
    );
    if (ctx.sharedCache) ctx.sharedCache.defs = definitions;
  }
  const customFields: Record<string, unknown> = {};
  const system: Record<string, string | null> = {};
  const result: { deadline?: string | null; priority?: StepFieldValues['priority'] } = {};
  for (const write of writes) {
    const fieldId = customFieldIdOfKey(write.field);
    const definition = fieldId !== null ? definitions.get(fieldId) : undefined;
    if (fieldId !== null && !definition) {
      stepWriteLogger.warn(
        `Пропущена запись в удалённый атрибут ${fieldId} при выполнении шага для ${ctx.host.kind}:${ctx.host.id}`,
      );
      continue;
    }
    let value: unknown;
    if (write.value.kind === 'value') {
      value = write.value.value;
    } else if (write.value.kind === 'actor') {
      if (!ctx.actor.id || ctx.actor.id === NIL_ACTOR_ID) {
        throw await deps.fail('field_invalid');
      }
      value = ctx.actor.id;
    } else if (write.value.kind === 'today') {
      value = companyDate(new Date());
    } else if (write.value.kind === 'self_ref') {
      value = ctx.host.id;
    } else if (write.value.kind === 'previous_step_record') {
      const prevId = ctx.state?.lastCreatedTask?.id;
      if (!prevId) throw await deps.fail('field_invalid');
      value = prevId;
    } else {
      const evalHost =
        write.value.source === 'trigger' && ctx.triggerHost ? ctx.triggerHost : ctx.host;
      const hostData = formulaHostFromSnapshot(evalHost);
      const computed = await deps.cells.evaluate(evalHost.kind, evalHost.id, write.value.formula, {
        actor: ctx.actor,
        tx,
        ...(ctx.trustHost || write.value.source === 'trigger' ? { trustHost: true } : {}),
        ...(definition ? { fieldId: definition.id, fieldType: definition.type } : {}),
        ...(hostData ? { hostData } : {}),
      });
      if (computed.error !== null) {
        throw await deps.fail('formula_error');
      }
      value = computed.value ?? null;
    }
    // Системные поля проверяются здесь: значение формулы могло не совпасть
    // с типом (срок — ISO-момент, приоритет — словарь задачи), а писать
    // негодное в окно/писатель нельзя (аудит безопасности #634).
    // Срок-дата (формула «срок письма», #463) — конец этого дня по поясу
    // компании: задача ждёт момент, а не полночь UTC.
    if (write.field === 'deadline' && typeof value === 'string' && DATE_ONLY.test(value)) {
      value = companyDayEnd(value);
    }
    if (fieldId !== null) customFields[fieldId] = value;
    else if (write.field === 'deadline' && isDeadline(value)) result.deadline = value;
    else if (write.field === 'priority' && isPriority(value)) result.priority = value;
    else if (write.field === 'endDate' && isIsoDate(value)) system.endDate = value;
    else if (isLetterSystemField(write.field) && (value === null || typeof value === 'string')) {
      system[write.field] = value;
    } else throw await deps.fail('field_invalid');
  }
  return {
    ...result,
    ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
    ...(Object.keys(system).length > 0 ? { system } : {}),
  };
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
