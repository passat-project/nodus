/* eslint-disable nodus-internal/max-lines-warn -- репозиторий типов процессов: каталог и workflowIdOf выборки (#635) */
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { parsePress, parseRules } from '../workflow/transition-rules.js';
import { parseForm } from '../workflow/transition-form.js';
import type { LoadedWorkflow } from '../workflow/workflow.repository.js';

/**
 * Библиотека типов процессов (#378, ADR-0024): CRUD типов и копирование
 * маршрутов-основ. Код типов из редактора генерирует сервер
 * (`custom-<8 символов>`); копия маршрута получает НОВЫЕ id стадий/переходов
 * (цели route_if перемапливаются), version 1 и считается опубликованной.
 */
@Injectable()
export class ProcessTypesRepository {
  constructor(private readonly prisma: PrismaService) {}

  list(archived: 'exclude' | 'include' | 'only', category?: string) {
    return this.prisma.processType.findMany({
      where: {
        ...(category ? { category } : {}),
        ...(archived === 'include'
          ? {}
          : archived === 'only'
            ? { archivedAt: { not: null } }
            : { archivedAt: null }),
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
  }

  /** Типы по id пачкой (гидратация DTO сущностей; поддерживает активную tx). */
  findByIds(ids: readonly string[], tx?: TransactionClient) {
    if (ids.length === 0) return Promise.resolve([]);
    const client = tx ?? this.prisma;
    return client.processType.findMany({ where: { id: { in: [...ids] } } });
  }

  /** Серии нумерации пачкой (#55): префикс для DTO типа. */
  seriesRefs(ids: readonly string[]): Promise<{ id: string; prefix: string }[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.prisma.numberSeries.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, prefix: true },
    });
  }

  /** Системный тип по коду каталога (запасной тип создания). */
  findByCode(code: string) {
    return this.prisma.processType.findUnique({ where: { code } });
  }

  /** Живой тип по id (смена типа задачи). */
  findLiveById(id: string) {
    return this.prisma.processType.findFirst({ where: { id, archivedAt: null } });
  }

  /** Тип по id, включая архивные (настройки, архивация/восстановление). */
  findById(id: string) {
    return this.prisma.processType.findUnique({ where: { id } });
  }

  createType(tx: TransactionClient, data: Prisma.ProcessTypeUncheckedCreateInput) {
    return tx.processType.create({ data });
  }

  async updateType(
    tx: TransactionClient,
    id: string,
    data: Prisma.ProcessTypeUncheckedUpdateInput,
  ): Promise<void> {
    await tx.processType.update({ where: { id }, data });
  }

  /** Конфигурация типа целиком (#432): разделы заменяются, не сливаются.
   *  `markCustomized=false` — правка только «где создаётся» (#665): это не
   *  настройка маршрута, и системный каталог не должен считаться
   *  настроенным вручную (иначе его ревизии замирают навсегда). */
  async updateConfig(
    tx: TransactionClient,
    id: string,
    config: unknown,
    opts: { markCustomized?: boolean } = {},
  ): Promise<void> {
    await tx.processType.update({
      where: { id },
      data: {
        config: config as Prisma.InputJsonValue,
        ...(opts.markCustomized === false ? {} : { customizedAt: new Date() }),
      },
    });
  }

  findLiveByName(name: string, exceptId?: string) {
    return this.prisma.processType.findFirst({
      where: { name, archivedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
  }

  /** Типы записей, исключившие тип проекта из мест создания (#665): копия
   *  типа проекта наследует исключения основы (#857). Обе категории — задача
   *  и письмо; конфиг нормализует подписчик. */
  async listExcludingProjectType(
    projectTypeId: string,
  ): Promise<{ id: string; config: unknown }[]> {
    return this.prisma.$queryRaw<{ id: string; config: unknown }[]>(Prisma.sql`
      SELECT id, config FROM process_types
      WHERE config->'creation'->'excludedProjectTypeIds'
        @> jsonb_build_array(${projectTypeId}::text)
    `);
  }

  async maxSortOrder(): Promise<number> {
    const last = await this.prisma.processType.findFirst({
      orderBy: { sortOrder: 'desc' },
      select: { sortOrder: true },
    });
    return (last?.sortOrder ?? -1) + 1;
  }

  async workflowIdOf(typeId: string): Promise<string> {
    const entry = await this.prisma.workflowSchemeEntry.findFirst({
      where: { processTypeId: typeId, scheme: { isDefault: true } },
      select: { workflowId: true },
    });
    if (!entry) throw DomainException.notFound('Workflow for process type not found');
    return entry.workflowId;
  }

  /** workflowId по каждому живому типу (для списка). */
  async workflowMap(): Promise<Map<string, string>> {
    const entries = await this.prisma.workflowSchemeEntry.findMany({
      where: { scheme: { isDefault: true } },
      select: { processTypeId: true, workflowId: true },
    });
    return new Map(entries.map((e) => [e.processTypeId, e.workflowId]));
  }

  /** Опубликованная форма создания по каждому маршруту (#432): список типов
   *  отдаёт её в DTO — один запрос на весь список, а не на строку. */
  async creationMap(workflowIds: readonly string[]): Promise<Map<string, unknown>> {
    const unique = [...new Set(workflowIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.prisma.workflow.findMany({
      where: { id: { in: unique } },
      select: { id: true, creation: true },
    });
    return new Map(rows.map((row) => [row.id, row.creation]));
  }

  /** Опубликованные ветки старта по каждому маршруту (#1808 Р5). */
  async startBranchesMap(workflowIds: readonly string[]): Promise<Map<string, unknown>> {
    const unique = [...new Set(workflowIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.prisma.workflow.findMany({
      where: { id: { in: unique } },
      select: { id: true, startBranches: true },
    });
    return new Map(rows.map((row) => [row.id, row.startBranches]));
  }

  /** Копия маршрута-основы: новые id, каталог-кодов нет, route_if цели
   *  перемапливаются на новые стадии. Возвращает id нового маршрута. */
  async copyWorkflow(
    tx: TransactionClient,
    source: LoadedWorkflow,
    def: {
      name: string;
      publishedById: string;
      /** Вид маршрута = категория сущности (task | letter). */
      kind: string;
      code?: string;
      publishedAt?: Date | null;
      /** Форма создания основы (#432): копия типа работает как оригинал. */
      creation?: unknown;
    },
  ): Promise<string> {
    const created = await tx.workflow.create({
      data: {
        code: def.code ?? null,
        name: def.name,
        kind: def.kind,
        version: 1,
        publishedAt: def.publishedAt ?? new Date(),
        publishedById: def.publishedById,
        customizedAt: new Date(),
        ...(def.creation === undefined || def.creation === null
          ? {}
          : { creation: def.creation as Prisma.InputJsonValue }),
      },
    });
    const idMap = new Map<string, string>();
    for (const stage of source.stages) {
      const copy = await tx.workflowStage.create({
        data: {
          workflowId: created.id,
          code: null,
          name: stage.name,
          color: stage.color,
          sortOrder: stage.sortOrder,
          systemState: stage.systemState,
          outcome: stage.outcome,
          // «Результат выдан» (#635): копия типа работает как оригинал.
          resultIssued: stage.resultIssued,
          isInitial: stage.isInitial,
        },
      });
      idMap.set(stage.id, copy.id);
    }
    for (const transition of source.transitions) {
      const rules = parseRules(transition.rules);
      const steps = rules.steps.map((pf) =>
        pf.kind === 'route_if' ? { ...pf, toStageId: idMap.get(pf.toStageId) ?? pf.toStageId } : pf,
      );
      await tx.workflowTransition.create({
        data: {
          workflowId: created.id,
          code: null,
          name: transition.name,
          fromStageId: transition.fromStageId ? (idMap.get(transition.fromStageId) ?? null) : null,
          toStageId: idMap.get(transition.toStageId) ?? transition.toStageId,
          display: transition.display,
          intent: transition.intent,
          sortOrder: transition.sortOrder,
          rules: { ...rules, steps } as Prisma.InputJsonValue,
          // Окно при нажатии — часть документа маршрута (#380): копия типа
          // несёт его вместе с правилами; коллективная кнопка (#434) — тоже,
          // иначе копия молча теряет сбор отметок.
          form: parseForm(transition.form) as Prisma.InputJsonValue,
          press: transition.press
            ? (parsePress(transition.press) as Prisma.InputJsonValue)
            : Prisma.DbNull,
        },
      });
    }
    // Действия без смены статуса (#633): копия типа работает как оригинал.
    for (const action of source.actions ?? []) {
      await tx.workflowAction.create({
        data: {
          workflowId: created.id,
          code: null,
          name: action.name,
          stageId: action.stageId ? (idMap.get(action.stageId) ?? null) : null,
          display: action.display,
          intent: action.intent ?? 'service',
          sortOrder: action.sortOrder,
          rules: action.rules as Prisma.InputJsonValue,
          form: action.form as Prisma.InputJsonValue,
        },
      });
    }
    // BIZ-10 + #1808: копируем правила автоматизации (`workflows.rules`) и условные ветки
    // старта (`workflows.start_branches`) с перемапливанием id стадий и новыми UUID.
    if (source.id && source.id !== 'simple' && tx.workflow?.findUnique) {
      const sourceRow = await tx.workflow.findUnique({
        where: { id: source.id },
        select: { rules: true, startBranches: true },
      });
      const nextData: Prisma.WorkflowUpdateInput = {};
      if (Array.isArray(sourceRow?.rules) && sourceRow.rules.length > 0) {
        nextData.rules = remapRulesStageIds(sourceRow.rules, idMap) as Prisma.InputJsonValue;
      }
      if (Array.isArray(sourceRow?.startBranches) && sourceRow.startBranches.length > 0) {
        nextData.startBranches = sourceRow.startBranches.map((item) => {
          if (typeof item !== 'object' || item === null) return item;
          const branch = item as Record<string, unknown>;
          const toStageId =
            typeof branch.toStageId === 'string'
              ? (idMap.get(branch.toStageId) ?? branch.toStageId)
              : branch.toStageId;
          return { ...branch, id: randomUUID(), toStageId };
        }) as Prisma.InputJsonValue;
      }
      if (Object.keys(nextData).length > 0) {
        await tx.workflow.update({
          where: { id: created.id },
          data: nextData,
        });
      }
    }
    return created.id;
  }

  /** Привязки атрибутов основы → новому типу (#432; #631 — field_bindings; BIZ-10 —
   *  включая `defaultFormula` и `numberOnCreate`): копия типа сохраняет формулы колонок. */
  async copyTypeBindings(
    tx: TransactionClient,
    fromTypeId: string,
    toTypeId: string,
  ): Promise<void> {
    const rows = await tx.fieldBinding.findMany({
      where: { targetKind: 'process_type', targetId: fromTypeId },
      select: { definitionId: true, defaultFormula: true, numberOnCreate: true },
    });
    if (rows.length === 0) return;
    await tx.fieldBinding.createMany({
      data: rows.map((row) => ({
        definitionId: row.definitionId,
        targetKind: 'process_type',
        targetId: toTypeId,
        ...(row.defaultFormula !== null && row.defaultFormula !== undefined
          ? { defaultFormula: row.defaultFormula as Prisma.InputJsonValue }
          : {}),
        numberOnCreate: row.numberOnCreate ?? false,
      })),
      skipDuplicates: true,
    });
  }

  async attachToDefaultScheme(tx: TransactionClient, typeId: string, workflowId: string) {
    const scheme = await tx.workflowScheme.findFirstOrThrow({ where: { isDefault: true } });
    await tx.workflowSchemeEntry.upsert({
      where: { schemeId_processTypeId: { schemeId: scheme.id, processTypeId: typeId } },
      update: { workflowId },
      create: { schemeId: scheme.id, processTypeId: typeId, workflowId },
    });
  }

  /** Простой маршрут-основа «Ожидает → В работе → Завершена». */
  createSimpleWorkflow(
    tx: TransactionClient,
    def: { name: string; publishedById: string; kind: string },
  ) {
    return this.copyWorkflow(tx, SIMPLE_WORKFLOW, def);
  }
}

/** Минимальный маршрут «в памяти» для основы simple. */
const SIMPLE_WORKFLOW: LoadedWorkflow = {
  id: 'simple',
  actions: [],
  stages: [
    {
      id: 's-new',
      code: null,
      name: 'Ожидает',
      systemState: 'backlog',
      archivedAt: null,
      workflowId: 'simple',
      color: 'neutral',
      sortOrder: 0,
      isInitial: true,
      outcome: null,
      resultIssued: false,
    },
    {
      id: 's-wip',
      code: null,
      name: 'В работе',
      systemState: 'active',
      archivedAt: null,
      workflowId: 'simple',
      color: 'success',
      sortOrder: 1,
      isInitial: false,
      outcome: null,
      resultIssued: false,
    },
    {
      id: 's-done',
      code: null,
      name: 'Завершена',
      systemState: 'closed',
      archivedAt: null,
      workflowId: 'simple',
      color: 'info',
      sortOrder: 2,
      isInitial: false,
      outcome: 'success',
      resultIssued: false,
    },
  ],
  transitions: [
    {
      id: 't-start',
      name: 'Взять в работу',
      fromStageId: 's-new',
      toStageId: 's-wip',
      display: 'primary',
      intent: 'action',
      sortOrder: 0,
      rules: parseRules({ conditions: [{ kind: 'role_in', roles: ['assignee', 'coexecutor'] }] }),
      form: parseForm({}),
    },
    {
      id: 't-complete',
      name: 'Завершить',
      fromStageId: 's-wip',
      toStageId: 's-done',
      display: 'primary',
      intent: 'action',
      sortOrder: 1,
      rules: parseRules({
        conditions: [{ kind: 'role_in', roles: ['assignee'] }],
        validators: [{ kind: 'no_open_subtasks' }],
      }),
      form: parseForm({}),
    },
  ],
};

/**
 * Перемапливает `stageId`/`toStageId` внутри JSONB-правил маршрута при копировании
 * типа процесса и назначает новым правилам свежие UUID (BIZ-10).
 */
function remapRulesStageIds(
  rules: readonly unknown[],
  stageIdMap: ReadonlyMap<string, string>,
): unknown[] {
  const remapNode = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(remapNode);
    if (!value || typeof value !== 'object') return value;
    const obj = value as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if ((k === 'stageId' || k === 'toStageId') && typeof v === 'string') {
        copy[k] = stageIdMap.get(v) ?? v;
      } else {
        copy[k] = remapNode(v);
      }
    }
    return copy;
  };
  return rules.map((raw) => {
    const remapped = remapNode(raw);
    if (remapped && typeof remapped === 'object' && !Array.isArray(remapped)) {
      return { ...(remapped as Record<string, unknown>), id: randomUUID() };
    }
    return remapped;
  });
}
