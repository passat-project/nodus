import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  Permission,
  workflowRuleRunReasonSchema,
  workflowRuleRunStatusSchema,
  type AuthUser,
  type WorkflowRuleRun,
  type WorkflowRuleRunReason,
  type WorkflowRuleRunsQuery,
  type WorkflowRuleState,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  LETTER_REF_READER,
  type LetterRefReader,
} from '../../correspondence/ports/letter-ref-reader.port.js';
import {
  FIELD_BINDING_TARGET_READER,
  type FieldBindingTargetReader,
} from '../../projects/ports/field-binding-targets.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../ports/process-catalog-reader.port.js';
import {
  assertProjectEditorRegistryAccess,
  collectWorkflowRegistryRefs,
} from '../workflow/editor/publish-registry-checks.js';
import { WorkflowRepository } from '../workflow/workflow.repository.js';
import { WorkflowRulesRepository, type RuleRunRow } from './workflow-rules.repository.js';
import {
  namesOfKind,
  stateOf,
  stepRecordOf,
  storedReportSchema,
  type RecordNames,
} from './workflow-rules.service.helpers.js';

/**
 * Журнал правил и их включение (#448): последние запуски («почему не
 * сработало»), состояния вне документа и ручное включение после
 * автоотключения. Имена записей отдаются только видимым смотрящему — журнал
 * не оракул доступа (видимость одна, #635): невидимая запись — `null`.
 * Запись отказа шага пере-резолвится тем же механизмом: чужой сбой не
 * раскрывает запись, которую смотрящий журнал не видит.
 */
@Injectable()
export class WorkflowRulesService {
  constructor(
    private readonly repo: WorkflowRulesRepository,
    private readonly workflows: WorkflowRepository,
    private readonly txRunner: TransactionRunner,
    @Inject(TASK_REF_READER) private readonly tasks: TaskRefReader,
    @Inject(LETTER_REF_READER) private readonly letters: LetterRefReader,
    @Optional()
    @Inject(PROJECT_READER)
    private readonly projects?: ProjectReader,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
    @Optional()
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly customFields?: CustomFieldRegistry,
    @Optional()
    @Inject(forwardRef(() => FIELD_BINDING_TARGET_READER))
    private readonly nodeKinds?: FieldBindingTargetReader,
    @Optional()
    @Inject(forwardRef(() => PROCESS_CATALOG_READER))
    private readonly catalog?: ProcessCatalogReader,
  ) {}

  /** `GET /workflows/:id/rules/:ruleId/runs` — последние запуски правила. */
  async runs(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    workflowId: string,
    ruleId: string,
    query: WorkflowRuleRunsQuery,
  ): Promise<WorkflowRuleRun[]> {
    await this.assertWorkflow(workflowId, user);
    const rows = await this.repo.runs(workflowId, ruleId, query.limit);
    const names = await this.namesOf(user, rows);
    // Скрываем строки журнала по невидимым смотрящему записям всех видов, чтобы журнал
    // не раскрывал UUID, таймстемпы и исход условий по секретным/чужим сущностям (#856).
    return rows
      .filter((row) => namesOfKind(names, row.recordKind).has(row.recordId))
      .map((row) => this.runOf(row, names));
  }

  /** `GET /workflows/:id/rules/states` — сбои и автоотключение правил. */
  async states(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    workflowId: string,
  ): Promise<WorkflowRuleState[]> {
    const kind = await this.assertWorkflow(workflowId, user);
    // Счётчики сбоев по маршруту проекта агрегируются по всем проектам типа, включая секретные;
    // без `project.view_secret` и `workflow.manage` скрываем их, чтобы исключить side-channel oracle (#856).
    if (
      kind === 'project' &&
      !user.permissions.includes(Permission.WORKFLOW_MANAGE) &&
      !user.permissions.includes(Permission.PROJECT_VIEW_SECRET)
    ) {
      return [];
    }
    return (await this.repo.statesOf(workflowId)).map(stateOf);
  }

  /** `POST /workflows/:id/rules/:ruleId/enable` — сброс сбоев и
   *  автоотключения. Правило обязано быть в опубликованном документе: иначе
   *  включать нечего. */
  async enable(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    workflowId: string,
    ruleId: string,
  ): Promise<WorkflowRuleState> {
    const kind = await this.assertWorkflow(workflowId, user);
    const rules = await this.repo.publishedRules(workflowId);
    const rule = rules.find((item) => item.id === ruleId);
    if (!rule) {
      throw DomainException.notFound('Rule not found');
    }
    await this.txRunner.run(async (tx) => {
      // Редактор без `workflow.manage` не может реактивировать админское/системное правило проекта (#856).
      if (kind === 'project' && !user.permissions.includes(Permission.WORKFLOW_MANAGE)) {
        const refs = collectWorkflowRegistryRefs({ transitions: [], actions: [], rules: [rule] });
        await assertProjectEditorRegistryAccess(this.registries, refs, user, tx, {
          customFields: this.customFields,
          nodeKinds: this.nodeKinds,
          catalog: this.catalog,
        });
      }
      await this.repo.resetState(tx, workflowId, ruleId);
    });
    const state = await this.repo.stateOf(workflowId, ruleId);
    return stateOf(state ?? { ruleId, failures: 0, disabledAt: null });
  }

  /** Маршрут журнала — маршрут типа (`task | letter | project`, #856) + проверка
   *  права редактирования категории (`project.setup.manage` или `workflow.manage`). */
  private async assertWorkflow(
    workflowId: string,
    user: Pick<AuthUser, 'permissions'>,
  ): Promise<string> {
    // Отсекаем пользователей без прав настройки до запроса в БД (защита от 403/404-оракула).
    if (
      !user.permissions.includes(Permission.WORKFLOW_MANAGE) &&
      !user.permissions.includes(Permission.PROJECT_SETUP_MANAGE)
    ) {
      throw DomainException.forbidden('Missing workflow management permission');
    }
    const workflow = await this.workflows.findMeta(workflowId);
    // Экземплярные копии маршрутов проектов (`ownerId !== null`) правятся и читаются только через `/projects/:id/scheme`.
    if (
      !workflow ||
      workflow.ownerId !== null ||
      !['task', 'letter', 'project'].includes(workflow.kind)
    ) {
      throw DomainException.notFound('Workflow not found');
    }
    if (workflow.kind === 'project') {
      if (!user.permissions.includes(Permission.PROJECT_SETUP_MANAGE)) {
        throw DomainException.forbidden(
          `Missing required permission: ${Permission.PROJECT_SETUP_MANAGE}`,
        );
      }
      return workflow.kind;
    }
    // Для маршрутов задач/писем без `workflow.manage` возвращаем 404 (без 403/404-оракула скрытых типов).
    if (!user.permissions.includes(Permission.WORKFLOW_MANAGE)) {
      throw DomainException.notFound('Workflow not found');
    }
    return workflow.kind;
  }

  private runOf(row: RuleRunRow, names: RecordNames): WorkflowRuleRun {
    // Вид записи ограничен CHECK-ом таблицы (task | letter | project | node).
    const recordKind = row.recordKind as WorkflowRuleRun['recordKind'];
    const report = storedReportSchema.safeParse(row.report);
    const reason = row.reason === null ? null : workflowRuleRunReasonSchema.safeParse(row.reason);
    const status = workflowRuleRunStatusSchema.safeParse(row.status);
    return {
      id: row.id,
      ruleId: row.ruleId,
      recordKind,
      recordId: row.recordId,
      recordName:
        recordKind === 'task'
          ? (names.task.get(row.recordId) ?? null)
          : recordKind === 'letter'
            ? (names.letter.get(row.recordId) ?? null)
            : recordKind === 'project'
              ? (names.project.get(row.recordId) ?? null)
              : recordKind === 'node'
                ? (names.node.get(row.recordId) ?? null)
                : recordKind === 'registry_row'
                  ? (names.registryRow.get(row.recordId) ?? null)
                  : null,
      eventId: row.eventId,
      status: status.success ? status.data : 'failed',
      reason: reason && reason.success ? this.reasonOf(reason.data, names) : null,
      report: report.success
        ? report.data.map((entry) => ({
            ...entry,
            records: entry.records
              .filter((record) => namesOfKind(names, record.kind).has(record.id))
              .map((record) => ({
                kind: record.kind,
                id: record.id,
                name: namesOfKind(names, record.kind).get(record.id) ?? null,
              })),
          }))
        : [],
      createdAt: row.createdAt.toISOString(),
    };
  }

  /** Причина запуска: запись отказа шага пере-резолвится по видимости
   *  смотрящего журнал — имя записи не оракул доступа (видимость одна, #635).
   *  Резолвят те же порты ссылок задач и писем, что имена отчёта шагов:
   *  запись другого вида (проект, папка) имени не получает. Невидима — записи
   *  в деталях нет, отметка «недоступна», текст причины цели убран: он тоже
   *  мог назвать запись. */
  private reasonOf(reason: WorkflowRuleRunReason, names: RecordNames): WorkflowRuleRunReason {
    if (reason.kind !== 'step') return reason;
    const record = stepRecordOf(reason.details);
    if (record === null) return reason;
    const name = namesOfKind(names, record.entityKind).get(record.id);
    if (name !== undefined) {
      return { kind: 'step', details: { ...reason.details, record: { ...record, name } } };
    }
    const details: Record<string, unknown> = {
      ...reason.details,
      record: null,
      hiddenRecord: true,
    };
    delete details['detail'];
    return { kind: 'step', details };
  }

  /** Имена записей журнала пачкой: ссылки владельцев + видимость смотрящего. */
  private async namesOf(
    user: Pick<AuthUser, 'id' | 'permissions'>,
    rows: readonly RuleRunRow[],
  ): Promise<RecordNames> {
    const taskIds = new Set<string>();
    const letterIds = new Set<string>();
    const projectIds = new Set<string>();
    const nodeIds = new Set<string>();
    const registryRowIds = new Set<string>();
    const collect = (kind: string, id: string): void => {
      if (kind === 'task') taskIds.add(id);
      else if (kind === 'letter') letterIds.add(id);
      else if (kind === 'project') projectIds.add(id);
      else if (kind === 'node') nodeIds.add(id);
      else if (kind === 'registry_row') registryRowIds.add(id);
    };
    for (const row of rows) {
      collect(row.recordKind, row.recordId);
      const failed = row.reason === null ? null : workflowRuleRunReasonSchema.safeParse(row.reason);
      if (failed?.success && failed.data.kind === 'step') {
        const record = stepRecordOf(failed.data.details);
        if (record) collect(record.entityKind, record.id);
      }
      const report = storedReportSchema.safeParse(row.report);
      if (!report.success) continue;
      for (const entry of report.data) {
        for (const record of entry.records) collect(record.kind, record.id);
      }
    }
    const viewer = { id: user.id, permissions: user.permissions };
    // Для папок (`node`) определяем проект через порт и проверяем видимость проекта глазами viewer.
    const nodeMeta =
      nodeIds.size > 0 && this.projects && typeof this.projects.numberContext === 'function'
        ? (await this.projects.numberContext([], [...nodeIds])).nodes
        : [];
    for (const node of nodeMeta) projectIds.add(node.projectId);
    const [taskRefs, taskVisible, letterRefs, letterVisible, projectRefs, rowRefs] =
      await Promise.all([
        taskIds.size > 0 ? this.tasks.refs([...taskIds]) : [],
        taskIds.size > 0 ? this.tasks.visibleForMany([...taskIds], viewer) : new Set<string>(),
        letterIds.size > 0 ? this.letters.refs([...letterIds]) : [],
        letterIds.size > 0
          ? this.letters.visibleForMany([...letterIds], viewer)
          : new Set<string>(),
        projectIds.size > 0 && this.projects ? this.projects.refsFor(viewer, [...projectIds]) : [],
        registryRowIds.size > 0 && this.registries
          ? this.registries.rowRefsFor(viewer, [...registryRowIds])
          : [],
      ]);
    const names: RecordNames = {
      task: new Map(),
      letter: new Map(),
      project: new Map(),
      node: new Map(),
      registryRow: new Map(),
    };
    for (const ref of taskRefs) {
      if (taskVisible.has(ref.id)) names.task.set(ref.id, ref.name);
    }
    for (const ref of letterRefs) {
      if (letterVisible.has(ref.id)) names.letter.set(ref.id, ref.name);
    }
    for (const ref of projectRefs) {
      names.project.set(ref.id, ref.name);
    }
    for (const node of nodeMeta) {
      if (names.project.has(node.projectId)) names.node.set(node.id, node.name);
    }
    for (const ref of rowRefs) {
      names.registryRow.set(ref.id, ref.name);
    }
    return names;
  }
}
