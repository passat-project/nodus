import type { LetterBox, LetterListPreset, ListLettersQuery } from '@nodus/contracts';

import type { CatalogStageFlag } from '../../../core/lists/list-ext-sql.js';
import { Prisma } from '../../../generated/prisma/client.js';

/** Группы stage_id, выделяемые из живых стадий категории `letter` (#465). */
export interface LetterJournalStages {
  /** Стадии очереди канцелярии для исходящих (`on_registration`, `ready_to_send`). */
  registrarStageIds: string[];
  /** Стадии исходящего «Готово к отправке» (`ready_to_send`) — для порога застоя (#1416). */
  readyToSendStageIds: string[];
  /** Стадии «Ждёт закрытия» (`awaiting_close`). */
  awaitingCloseStageIds: string[];
  /** Активные рабочие стадии входящего для пресета «Не отвечено» (кроме ознакомления). */
  unansweredStageIds: string[];
}

/** Извлекает ключевые множества stage_id из живых стадий писем одним проходом. */
export function extractJournalStages(flags: readonly CatalogStageFlag[]): LetterJournalStages {
  const registrarStageIds: string[] = [];
  const readyToSendStageIds: string[] = [];
  const awaitingCloseStageIds: string[] = [];
  const unansweredStageIds: string[] = [];
  for (const stage of flags) {
    if (stage.code === 'on_registration' || stage.code === 'ready_to_send') {
      registrarStageIds.push(stage.id);
    }
    if (stage.code === 'ready_to_send') {
      readyToSendStageIds.push(stage.id);
    }
    if (stage.code === 'awaiting_close') {
      awaitingCloseStageIds.push(stage.id);
    }
    if (stage.systemState === 'active' && stage.code !== 'acquainting') {
      unansweredStageIds.push(stage.id);
    }
  }
  return { registrarStageIds, readyToSendStageIds, awaitingCloseStageIds, unansweredStageIds };
}

/** Преобразует непустой массив UUID в SQL-массив `ARRAY[...]::uuid[]`. */
export function uuidArraySql(ids: readonly string[]): Prisma.Sql {
  return Prisma.sql`ARRAY[${Prisma.join(
    ids.map((id) => Prisma.sql`${id}::uuid`),
    ', ',
  )}]::uuid[]`;
}

/**
 * Единый SQL-предикат «требует моего действия» (#465, ADR-0026):
 * переиспользуется 1:1 в счётчике (`LetterCountersService`), пресете
 * `action_required`, сортировке «мои сверху» и метке строки `requiresMyAction`.
 */
export function requiresMyActionSql(
  userId: string,
  canRegister: boolean,
  registrarStageIds: readonly string[],
): Prisma.Sql {
  const parts: Prisma.Sql[] = [
    Prisma.sql`EXISTS (
      SELECT 1 FROM letter_action_holders lah
      WHERE lah.letter_id = l.id AND lah.user_id = ${userId}::uuid
    )`,
  ];
  if (canRegister) {
    // Новые незарегистрированные входящие — очередь канцелярии.
    parts.push(
      Prisma.sql`(l.direction = 'incoming' AND l.registered_at IS NULL AND l.system_state <> 'closed')`,
    );
    // Исходящие на регистрации и готовые к отправке — очередь канцелярии.
    if (registrarStageIds.length > 0) {
      parts.push(
        Prisma.sql`(l.direction = 'outgoing' AND l.stage_id = ANY(${uuidArraySql(registrarStageIds)}))`,
      );
    }
  }
  return Prisma.sql`(${Prisma.join(parts, ' OR ')})`;
}

/**
 * Единый SQL-предикат просроченных входящих писем по сроку ответа для
 * исполнителя и расписавшего (#1416): используется 1:1 и в `GET /letters/counters`,
 * и в пресете `preset=overdue` (кнопка «Просрочено» в шапке журнала).
 */
export function incomingOverdueSql(userId: string, today: string): Prisma.Sql {
  return Prisma.sql`(
    l.response_deadline IS NOT NULL
    AND l.response_deadline < ${today}::date
    AND l.system_state NOT IN ('done', 'closed')
    AND (l.executor_id = ${userId}::uuid OR l.resolver_id = ${userId}::uuid)
  )`;
}

/**
 * Серверный SQL-предикат встроенного пресета журнала (#465).
 * Видимость (конфиденциальность и чужие черновики) уже отсечена в `frameSql`.
 */
export function presetSql(
  preset: LetterListPreset,
  ctx: {
    userId: string;
    canRegister: boolean;
    stages: LetterJournalStages;
    box?: LetterBox;
    today: string;
  },
): Prisma.Sql {
  switch (preset) {
    case 'action_required':
      return requiresMyActionSql(ctx.userId, ctx.canRegister, ctx.stages.registrarStageIds);
    case 'unanswered': {
      // «Не отвечено»: входящие от «На резолюции» до «Ждёт закрытия» (кроме ознакомления)
      // без зарегистрированного не-аннулированного исходящего ответа.
      const stageCond =
        ctx.stages.unansweredStageIds.length > 0
          ? Prisma.sql`l.stage_id = ANY(${uuidArraySql(ctx.stages.unansweredStageIds)})`
          : Prisma.sql`l.system_state = 'active'`;
      return Prisma.sql`(
        l.direction = 'incoming'
        AND l.registered_at IS NOT NULL
        AND ${stageCond}
        AND NOT EXISTS (
          SELECT 1
          FROM letter_relations lr
          JOIN letters r ON r.id = lr.letter_id
          WHERE lr.related_letter_id = l.id
            AND lr.kind = 'reply_to'
            AND r.direction = 'outgoing'
            AND r.deleted_at IS NULL
            AND r.registered_at IS NOT NULL
            AND COALESCE(r.stage_outcome, '') <> 'cancelled'
        )
      )`;
    }
    case 'awaiting_my_close':
      if (ctx.stages.awaitingCloseStageIds.length === 0) return Prisma.sql`FALSE`;
      return Prisma.sql`(
        l.stage_id = ANY(${uuidArraySql(ctx.stages.awaitingCloseStageIds)})
        AND l.resolver_id = ${ctx.userId}::uuid
      )`;
    case 'mine':
      return ctx.box === 'outgoing'
        ? Prisma.sql`l.created_by = ${ctx.userId}::uuid`
        : Prisma.sql`l.addressee_id = ${ctx.userId}::uuid`;
    case 'overdue':
      return incomingOverdueSql(ctx.userId, ctx.today);
    case 'confidential':
      return Prisma.sql`l.confidential = true`;
    case 'closed_unregistered':
      return ctx.canRegister
        ? Prisma.sql`(l.registered_at IS NULL AND l.direction = 'incoming' AND l.system_state = 'closed')`
        : Prisma.sql`FALSE`;
  }
}

/**
 * Серверные фильтры журнала писем из query-параметров (#465).
 * `portfolioProjectIds` — уже отфильтрованные по видимости id проектов портфеля (I3).
 * `hiddenProjectIds` — секретные проекты без доступа актора (отдают пустую выборку без оракула).
 */
export function journalFiltersSql(
  q: ListLettersQuery,
  portfolioProjectIds?: readonly string[],
  hiddenProjectIds?: readonly string[],
): Prisma.Sql[] {
  const and: Prisma.Sql[] = [];
  if (q.projectId) {
    const targetProject = q.projectId.toLowerCase();
    if (hiddenProjectIds?.some((id) => id.toLowerCase() === targetProject)) {
      and.push(Prisma.sql`FALSE`);
    } else {
      and.push(Prisma.sql`l.project_id = ${q.projectId}::uuid`);
    }
  }
  if (q.counterpartyId) and.push(Prisma.sql`l.counterparty_id = ${q.counterpartyId}::uuid`);
  if (q.portfolioId) {
    if (!portfolioProjectIds || portfolioProjectIds.length === 0) {
      and.push(Prisma.sql`FALSE`);
    } else {
      and.push(Prisma.sql`l.project_id = ANY(${uuidArraySql(portfolioProjectIds)})`);
    }
  }
  if (q.stageId) and.push(Prisma.sql`l.stage_id = ${q.stageId}::uuid`);
  if (q.addresseeId) and.push(Prisma.sql`l.addressee_id = ${q.addresseeId}::uuid`);
  if (q.executorId) and.push(Prisma.sql`l.executor_id = ${q.executorId}::uuid`);
  if (q.resolverId) and.push(Prisma.sql`l.resolver_id = ${q.resolverId}::uuid`);
  if (q.authorId) and.push(Prisma.sql`l.created_by = ${q.authorId}::uuid`);
  if (q.receiptMethodId) and.push(Prisma.sql`l.receipt_method_id = ${q.receiptMethodId}::uuid`);
  if (q.sendMethodId) and.push(Prisma.sql`l.send_method_id = ${q.sendMethodId}::uuid`);
  if (q.regDateFrom) and.push(Prisma.sql`l.reg_date >= ${q.regDateFrom}::date`);
  if (q.regDateTo) and.push(Prisma.sql`l.reg_date <= ${q.regDateTo}::date`);
  if (q.deadlineFrom) and.push(Prisma.sql`l.response_deadline >= ${q.deadlineFrom}::date`);
  if (q.deadlineTo) and.push(Prisma.sql`l.response_deadline <= ${q.deadlineTo}::date`);
  if (q.confidential !== undefined) and.push(Prisma.sql`l.confidential = ${q.confidential}`);
  return and;
}

/** Признак, что запрос использует серверный конвейер журналов #465. */
export function hasJournalQueryParams(q: ListLettersQuery): boolean {
  return (
    q.box !== undefined ||
    q.projectId !== undefined ||
    q.portfolioId !== undefined ||
    q.preset !== undefined ||
    q.stageId !== undefined ||
    q.addresseeId !== undefined ||
    q.executorId !== undefined ||
    q.resolverId !== undefined ||
    q.authorId !== undefined ||
    q.receiptMethodId !== undefined ||
    q.sendMethodId !== undefined ||
    q.regDateFrom !== undefined ||
    q.regDateTo !== undefined ||
    q.deadlineFrom !== undefined ||
    q.deadlineTo !== undefined ||
    q.confidential !== undefined
  );
}
