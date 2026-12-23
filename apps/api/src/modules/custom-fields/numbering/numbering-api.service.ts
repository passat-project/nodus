/* eslint-disable nodus-internal/max-lines-warn -- API счетов (#630): шесть операций окна правила в одном сервисе */
import { forwardRef, Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  filterWithLayoutFallback,
  numberEmptySegments,
  numberPeriodKey,
  Permission,
  type NumberContainerMissingReason,
  numberCountKey,
  resolveNumberContainers,
  type NumberBackfillGroup,
  type NumberBackfillPreview,
  type NumberContainerHit,
  type NumberCount,
  type NumberCountsResponse,
  type NumberCoverageResult,
  type NumberHostAssignment,
  type NumberHostKind,
  type NumberPreviewResult,
  type NumberSeriesRule,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  DICTIONARY_READER,
  type DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import {
  NUMBER_SERIES_STORE,
  type NumberSeriesData,
  type NumberSeriesStore,
} from '../../workflows/ports/number-series.port.js';
import { DefinitionsRepository } from '../definitions/definitions.repository.js';
import type { FieldDefinitionRow } from '../definitions/definition.mapper.js';
import {
  companyValuesOf,
  momentNow,
  nameOfSegment,
  participantsOf,
  placeOf,
  readerOf,
  render,
  resolveContainerHitsForSetNext,
  sampleOf,
} from './numbering-api.helpers.js';
import { insertionCodeCache, loadInsertionCodes } from './number-insertion.js';
import type { NumberActor, NumberHostRecord } from '../ports/number-host.port.js';
import { NUMBER_HOST_REGISTRY, type NumberHostRegistry } from '../ports/number-host.port.js';
import { NUMBER_ISSUE, type NumberIssue } from '../ports/number-issue.port.js';
import { NumberRefService } from './number-ref.service.js';
import {
  BACKFILL_SYNC_LIMIT,
  executeBackfillChunks,
  NumberBackfillJob,
  type NumberBackfillJobData,
} from './number-backfill.job.js';

/** Счётчик атрибута с правилом — то, что нужно API счетов. */
interface Counter {
  definition: FieldDefinitionRow;
  series: NumberSeriesData;
  rule: NumberSeriesRule;
}

/**
 * API счётчиков (#630, модель v3): охват правила, «Проверка на записи»,
 * «Текущие счета», «Следующий номер» (только вперёд), выдача существующим и
 * номера одной записи. Всё — серверное зеркало мок-мира
 * (`numbering-handlers.ts`); правила отказов те же.
 */
@Injectable()
export class NumberingApiService {
  constructor(
    private readonly definitions: DefinitionsRepository,
    @Inject(NUMBER_SERIES_STORE) private readonly series: NumberSeriesStore,
    @Inject(NUMBER_ISSUE) private readonly issue: NumberIssue,
    @Inject(NUMBER_HOST_REGISTRY) private readonly hosts: NumberHostRegistry,
    private readonly refs: NumberRefService,
    @Inject(DICTIONARY_READER) private readonly dictionaries: DictionaryReader,
    @Optional()
    @Inject(forwardRef(() => NumberBackfillJob))
    private readonly backfillJob?: NumberBackfillJob,
    @Optional()
    @Inject(USER_PROFILE_READER)
    private readonly profiles?: UserProfileReader,
    @Optional()
    @Inject(ROLE_MEMBERSHIP_READER)
    private readonly roles?: RoleMembershipReader,
  ) {}

  async coverage(
    tx: TransactionClient,
    actor: NumberActor,
    rule: NumberSeriesRule,
    participantTypeIds: readonly string[],
  ): Promise<NumberCoverageResult> {
    const hosts = await this.hosts.list(tx, actor, participantTypeIds);
    const definitions = await this.definitions.list(tx);
    const outside: { host: NumberHostRecord; reason: NumberContainerMissingReason }[] = [];
    for (const host of hosts) {
      const resolved = resolveNumberContainers(rule.containers, placeOf(host, definitions));
      if (!resolved.ok) outside.push({ host, reason: resolved.reason });
    }
    return {
      total: hosts.length,
      inside: hosts.length - outside.length,
      outside: outside
        .filter((entry) => entry.host.visible)
        .slice(0, 5)
        .map((entry) => sampleOf(entry.host, entry.reason)),
      hiddenOutside: outside.filter((entry) => !entry.host.visible).length,
    };
  }

  async preview(
    tx: TransactionClient,
    actor: NumberActor,
    body: {
      definitionId?: string;
      rule: NumberSeriesRule;
      participantTypeIds: readonly string[];
      host: { kind: NumberHostKind; id: string };
    },
  ): Promise<NumberPreviewResult> {
    const record = await this.hosts.find(tx, actor, body.host.kind, body.host.id);
    if (!record) throw DomainException.notFound('Number host not found');
    if (!body.participantTypeIds.includes(record.typeId)) {
      return { ok: false, hostName: record.name, reason: 'not_participant' };
    }
    const definitions = await this.definitions.list(tx);
    const place = placeOf(record, definitions);
    const resolved = resolveNumberContainers(body.rule.containers, place);
    if (!resolved.ok) return { ok: false, hostName: record.name, reason: resolved.reason };
    const company = companyValuesOf(definitions);
    const codes = insertionCodeCache();
    await loadInsertionCodes(this.dictionaries, definitions, body.rule.template, tx, codes);
    const reader = readerOf(record, definitions, company, codes.codes);
    const counter =
      body.definitionId && (await this.counterOf(tx, body.definitionId))
        ? await this.peek(tx, body.definitionId, resolved.hits)
        : { value: body.rule.startValue };
    const existing = body.definitionId ? record.target.sources.self[body.definitionId] : undefined;
    return {
      ok: true,
      hostName: record.name,
      containers: await this.refs.refs(tx, resolved.hits, body.rule.containers, actor),
      nextDisplay: render(body.rule, counter.value, reader),
      alreadyAssigned: typeof existing === 'string' && existing.length > 0 ? existing : null,
      emptySegments: numberEmptySegments(body.rule.template, reader).map((segment) =>
        nameOfSegment(segment, definitions),
      ),
    };
  }

  async counts(
    tx: TransactionClient,
    definitionId: string,
    actor: NumberActor,
    q: string,
  ): Promise<NumberCountsResponse> {
    const counter = await this.counterOrThrow(tx, definitionId);
    const rows = await this.series.counters(tx, counter.series.id);
    const items: NumberCount[] = [];
    for (const row of rows) {
      const containers = await this.refs.refs(tx, row.hits, counter.rule.containers, actor);
      const lastDisplay =
        row.lastValue >= counter.rule.startValue ? render(counter.rule, row.lastValue) : null;
      items.push({
        containers,
        periodKey: row.periodKey,
        lastValue: row.lastValue,
        lastDisplay,
        nextValue: row.lastValue + counter.rule.step,
        nextDisplay: render(counter.rule, row.lastValue + counter.rule.step),
      });
    }
    const filtered = filterWithLayoutFallback(items, q, (item, needle) =>
      item.containers.some((container) => container.name.toLowerCase().includes(needle)),
    );
    const issued =
      (await this.series.issuedCounts(tx, [counter.series.id])).get(counter.series.id) ?? 0;
    return {
      items: filtered,
      nextCursor: null,
      totals: { counts: items.length, issued },
    };
  }

  async setNext(
    tx: TransactionClient,
    definitionId: string,
    actor: NumberActor,
    body: { containerIds: readonly string[]; nextValue: number },
  ): Promise<NumberCountsResponse> {
    const counter = await this.counterOrThrow(tx, definitionId);
    const hits = await resolveContainerHitsForSetNext(
      { hosts: this.hosts, refs: this.refs },
      tx,
      counter.rule,
      body.containerIds,
      actor,
    );
    if (!hits) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'containerIds do not match the rule',
        {},
      );
    }
    await this.series.setNext(tx, counter.series.id, { hits, nextValue: body.nextValue });
    return this.counts(tx, definitionId, actor, '');
  }

  async backfillPreview(
    tx: TransactionClient,
    definitionId: string,
    actor: NumberActor,
  ): Promise<NumberBackfillPreview> {
    const counter = await this.counterOrThrow(tx, definitionId);
    const definitions = await this.definitions.list(tx);
    const company = companyValuesOf(definitions);
    const codes = insertionCodeCache();
    await loadInsertionCodes(this.dictionaries, definitions, counter.rule.template, tx, codes);
    const { items, blocked } = await this.backfillPlan(tx, actor, counter, codes.codes);
    const groups = new Map<
      string,
      {
        hits: NumberContainerHit[];
        count: number;
        first: number;
        last: number;
        record: NumberHostRecord;
        readerRecord: NumberHostRecord | null;
      }
    >();
    for (const item of items) {
      const key = numberCountKey(
        item.hits.map((hit) => hit.id),
        '',
      );
      const group = groups.get(key);
      if (!group) {
        groups.set(key, {
          hits: item.hits,
          count: 1,
          first: item.seq,
          last: item.seq,
          record: item.host,
          readerRecord: item.host.visible ? item.host : null,
        });
      } else {
        group.count += 1;
        group.last = item.seq;
        if (!group.readerRecord && item.host.visible) group.readerRecord = item.host;
      }
    }
    const out: NumberBackfillGroup[] = [];
    for (const group of [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 20)) {
      // Если в группе нет ни одной видимой актору записи, подставляем заглушку «…»,
      // чтобы не раскрыть значения полей скрытых строк реестра/задач (#636, SEC-5).
      const reader = group.readerRecord
        ? readerOf(group.readerRecord, definitions, company, codes.codes)
        : undefined;
      out.push({
        containers: await this.refs.refs(tx, group.hits, counter.rule.containers, actor),
        count: group.count,
        firstDisplay: render(counter.rule, group.first, reader),
        lastDisplay: render(counter.rule, group.last, reader),
      });
    }
    return {
      total: items.length,
      groups: out,
      blocked: blocked
        .filter((entry) => entry.host.visible)
        .slice(0, 5)
        .map((entry) => sampleOf(entry.host, entry.reason)),
      blockedTotal: blocked.length,
      emptyParts: items.filter((item) => item.empty).length,
    };
  }

  async backfill(
    txRunner: {
      run<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T>;
      read?<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T>;
      runRetryable?<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T>;
    },
    definitionId: string,
    actor: NumberActor,
    body: { expectedTotal: number; confirmEmptyNumberParts?: true },
  ): Promise<{ issued: number; queued?: number }> {
    const at = new Date();
    const runRead =
      typeof txRunner.read === 'function'
        ? txRunner.read.bind(txRunner)
        : txRunner.run.bind(txRunner);
    const { counter, definitions, codes, plan } = await runRead(async (tx) => {
      const counterRow = await this.counterOrThrow(tx, definitionId);
      const defs = await this.definitions.list(tx);
      const codeCache = insertionCodeCache();
      await loadInsertionCodes(this.dictionaries, defs, counterRow.rule.template, tx, codeCache);
      const planned = await this.backfillPlan(tx, actor, counterRow, codeCache.codes, defs, at);
      return { counter: counterRow, definitions: defs, codes: codeCache, plan: planned };
    });
    if (plan.items.length !== body.expectedTotal) {
      throw new DomainException(ErrorCode.NUMBER_BACKFILL_STALE, 'Records changed since preview', {
        total: plan.items.length,
      });
    }
    const eligible = plan.items.filter(
      (item) => !item.empty || body.confirmEmptyNumberParts === true,
    );
    if (eligible.length === 0) return { issued: 0 };
    // Большие пачки выносим в BullMQ-воркер чанками, передавая только `actorId` (без PII и снимка прав).
    if (eligible.length > BACKFILL_SYNC_LIMIT && this.backfillJob?.isReady) {
      await this.backfillJob.enqueue({
        definitionId,
        actorId: actor.id,
        confirmEmptyNumberParts: body.confirmEmptyNumberParts === true,
        atIso: at.toISOString(),
      });
      return { issued: 0, queued: eligible.length };
    }
    const issued = await executeBackfillChunks({
      txRunner,
      series: this.series,
      hosts: this.hosts,
      seriesId: counter.series.id,
      definitionId,
      actorId: actor.id,
      definitions,
      companyValues: companyValuesOf(definitions),
      codes: codes.codes,
      items: eligible,
      at,
    });
    return { issued };
  }

  /** Исполнение фоновой задачи массовой выдачи (вызывается из `NumberBackfillJob`):
   *  перепроверяет активность и актуальные права актёра до чтения хостов. */
  async runBackfillJob(
    txRunner: {
      run<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T>;
      read?<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T>;
      runRetryable?<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T>;
    },
    data: NumberBackfillJobData,
  ): Promise<number> {
    // Активность и права проверяются заново на момент исполнения воркером (fail-closed).
    if (!this.profiles || !this.roles) return 0;
    const active = await this.profiles.filterActiveUserIds([data.actorId]);
    if (!active.includes(data.actorId)) return 0;
    const permissions = await this.roles.effectivePermissions(data.actorId);
    if (!permissions.includes(Permission.CUSTOM_FIELD_MANAGE)) return 0;
    const actor: NumberActor = { id: data.actorId, permissions };
    const at = new Date(data.atIso);
    const runRead =
      typeof txRunner.read === 'function'
        ? txRunner.read.bind(txRunner)
        : txRunner.run.bind(txRunner);
    const { counter, definitions, codes, plan } = await runRead(async (tx) => {
      const counterRow = await this.counterOrThrow(tx, data.definitionId);
      const defs = await this.definitions.list(tx);
      const codeCache = insertionCodeCache();
      await loadInsertionCodes(this.dictionaries, defs, counterRow.rule.template, tx, codeCache);
      const planned = await this.backfillPlan(tx, actor, counterRow, codeCache.codes, defs, at);
      return { counter: counterRow, definitions: defs, codes: codeCache, plan: planned };
    });
    const eligible = plan.items.filter((item) => !item.empty || data.confirmEmptyNumberParts);
    if (eligible.length === 0) return 0;
    return executeBackfillChunks({
      txRunner,
      series: this.series,
      hosts: this.hosts,
      seriesId: counter.series.id,
      definitionId: data.definitionId,
      actorId: actor.id,
      definitions,
      companyValues: companyValuesOf(definitions),
      codes: codes.codes,
      items: eligible,
      at,
    });
  }

  async hostAssignments(
    tx: TransactionClient,
    actor: NumberActor,
    kind: NumberHostKind,
    id: string,
  ): Promise<{ items: NumberHostAssignment[] }> {
    const record = await this.hosts.find(tx, actor, kind, id);
    if (!record) throw DomainException.notFound('Number host not found');
    return { items: await this.issue.hostAssignments(tx, kind, id, actor) };
  }

  private async counterOf(tx: TransactionClient, id: string): Promise<Counter | null> {
    const definition = await this.definitions.findById(id, tx);
    if (definition?.type !== 'counter' || !definition.numberSeriesId) return null;
    const series = await this.series.byId(tx, definition.numberSeriesId);
    if (!series) return null;
    return {
      definition,
      series,
      rule: {
        containers: series.containers,
        period: series.period,
        template: series.template,
        startValue: series.startValue,
        step: series.step,
      },
    };
  }

  private async counterOrThrow(tx: TransactionClient, id: string): Promise<Counter> {
    const counter = await this.counterOf(tx, id);
    if (!counter) throw DomainException.notFound('Counter not found', { definitionId: id });
    return counter;
  }

  private async peek(
    tx: TransactionClient,
    definitionId: string,
    hits: readonly NumberContainerHit[],
  ): Promise<{ value: number }> {
    const counter = await this.counterOrThrow(tx, definitionId);
    const row = await this.series.counter(tx, counter.series.id, hits);
    return { value: row ? row.lastValue + counter.rule.step : counter.rule.startValue };
  }

  private async backfillPlan(
    tx: TransactionClient,
    actor: NumberActor,
    counter: Counter,
    codes: ReadonlyMap<string, string>,
    preloadedDefinitions?: readonly FieldDefinitionRow[],
    at?: Date,
  ): Promise<{
    items: { host: NumberHostRecord; hits: NumberContainerHit[]; seq: number; empty: boolean }[];
    blocked: { host: NumberHostRecord; reason: NumberContainerMissingReason }[];
  }> {
    const participants = participantsOf(counter.definition);
    const hosts = await this.hosts.list(tx, actor, participants);
    const definitions = preloadedDefinitions ?? (await this.definitions.list(tx));
    const company = companyValuesOf(definitions);
    const counters = await this.series.counters(tx, counter.series.id);
    const lastByKey = new Map(
      counters.map((row) => [
        numberCountKey(
          row.hits.map((h) => h.id),
          row.periodKey,
        ),
        row.lastValue,
      ]),
    );
    const nextByKey = new Map<string, number>();
    const items: {
      host: NumberHostRecord;
      hits: NumberContainerHit[];
      seq: number;
      empty: boolean;
    }[] = [];
    const blocked: { host: NumberHostRecord; reason: NumberContainerMissingReason }[] = [];
    const ordered = [...hosts].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    const periodKey = numberPeriodKey(counter.rule.period, momentNow(at));
    for (const host of ordered) {
      // Не выдаём номера невидимым актору записям (секретные проекты / закрытые реестры):
      // их контекстные поля обнулены ради изоляции и не должны записываться в реальный номер.
      if (!host.visible) continue;
      const value = host.target.sources.self[counter.definition.id];
      if (typeof value === 'string' && value.length > 0) continue;
      const place = placeOf(host, definitions);
      const resolved = resolveNumberContainers(counter.rule.containers, place);
      if (!resolved.ok) {
        blocked.push({ host, reason: resolved.reason });
        continue;
      }
      const key = numberCountKey(
        resolved.hits.map((hit) => hit.id),
        periodKey,
      );
      const seq =
        nextByKey.get(key) ??
        (lastByKey.get(key) ?? counter.rule.startValue - counter.rule.step) + counter.rule.step;
      nextByKey.set(key, seq + counter.rule.step);
      items.push({
        host,
        hits: resolved.hits,
        seq,
        empty:
          numberEmptySegments(counter.rule.template, readerOf(host, definitions, company, codes))
            .length > 0,
      });
    }
    return { items, blocked };
  }
}
