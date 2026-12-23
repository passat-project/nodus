import {
  STEP_LIMITS,
  WORKFLOW_EVENTS,
  type AutomationVia,
  type CatalogStep,
  type StepFailureReason,
  type StepPeople,
  type StepText,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { DomainException } from '../../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../../core/events/event-bus.js';
import type {
  ConditionHost,
  ConditionRecordData,
} from '../../../custom-fields/ports/condition-records.port.js';
import { entry } from './step-runner.helpers.js';
import type { StepReportEntry, StepRunContext } from './step-runner.service.js';

/** Зависимости шагов уведомлений и сообщений в чат (выделено из step-runner.service.ts). */
export interface StepNoticeRunnerDeps {
  events: EventBus;
  people: (tx: TransactionClient, host: ConditionHost, source: StepPeople) => Promise<string[]>;
  text: (
    tx: TransactionClient,
    text: StepText,
    path: string,
    kind: string,
    ctx: Pick<StepRunContext, 'host' | 'actor'>,
  ) => Promise<string>;
  failure: (
    tx: TransactionClient,
    ctx: Pick<StepRunContext, 'host' | 'actor'>,
    path: string,
    kind: string,
    reason: StepFailureReason,
    record: ConditionRecordData | null,
  ) => Promise<DomainException>;
  consumeOps: (
    tx: TransactionClient,
    ctx: Pick<StepRunContext, 'host' | 'actor' | 'budget'>,
    path: string,
    kind: string,
    count: number,
  ) => Promise<void>;
}

/** Проверяет, что хост поддерживает уведомления/сообщения (задача, письмо или проект, #856). */
async function noticeHost(
  deps: StepNoticeRunnerDeps,
  tx: TransactionClient,
  ctx: StepRunContext,
  path: string,
  kind: string,
): Promise<'task' | 'letter' | 'project'> {
  const host = ctx.host.kind;
  if (host === 'task' || host === 'letter' || host === 'project') return host;
  throw await deps.failure(tx, ctx, path, kind, 'record_unsupported', null);
}

/** Исполняет шаг `notify`: собирает получателей и публикует `workflow.step_notice`. */
export async function runNotifyStep(
  deps: StepNoticeRunnerDeps,
  tx: TransactionClient,
  step: Extract<CatalogStep, { kind: 'notify' }>,
  path: string,
  ctx: StepRunContext,
  via: AutomationVia,
): Promise<StepReportEntry> {
  const hostKind = await noticeHost(deps, tx, ctx, path, step.kind);
  await deps.consumeOps(tx, ctx, path, step.kind, 1);
  const recipients = new Set<string>();
  for (const source of step.recipients) {
    for (const userId of await deps.people(tx, ctx.host, source)) recipients.add(userId);
  }
  if (recipients.size > STEP_LIMITS.people) {
    throw await deps.failure(tx, ctx, path, step.kind, 'too_many_records', null);
  }
  const recipientIds = [...recipients];
  const text = await deps.text(tx, step.text, path, step.kind, ctx);
  if (recipientIds.length > 0 && text.length > 0) {
    await deps.events.emit(
      tx,
      WORKFLOW_EVENTS.STEP_NOTICE,
      { recordKind: hostKind, recordId: ctx.host.id, recipientIds, text, via },
      { actorId: ctx.actor.id, aggregateType: hostKind, aggregateId: ctx.host.id },
    );
  }
  return entry(path, step.kind, []);
}

/** Исполняет шаг `post_message`: рендерит текст и публикует `workflow.step_message`. */
export async function runPostMessageStep(
  deps: StepNoticeRunnerDeps,
  tx: TransactionClient,
  step: Extract<CatalogStep, { kind: 'post_message' }>,
  path: string,
  ctx: StepRunContext,
  via: AutomationVia,
): Promise<StepReportEntry> {
  const hostKind = await noticeHost(deps, tx, ctx, path, step.kind);
  await deps.consumeOps(tx, ctx, path, step.kind, 1);
  const text = await deps.text(tx, step.text, path, step.kind, ctx);
  if (text.length > 0) {
    await deps.events.emit(
      tx,
      WORKFLOW_EVENTS.STEP_MESSAGE,
      {
        to: step.to,
        recordKind: hostKind,
        recordId: ctx.host.id,
        authorId: ctx.actor.id,
        text,
        via,
        ...(step.attach === 'event_result' && ctx.eventRecord
          ? { eventRecord: ctx.eventRecord }
          : {}),
      },
      { actorId: ctx.actor.id, aggregateType: hostKind, aggregateId: ctx.host.id },
    );
  }
  return entry(path, step.kind, []);
}
