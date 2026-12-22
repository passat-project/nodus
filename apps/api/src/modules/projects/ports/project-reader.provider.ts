/* eslint-disable nodus-internal/max-lines-warn -- чтения места счёта (#630) держат видимость и дерево в одной точке порта */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  ErrorCode,
  Permission,
  type FilterGroup,
  type ProjectRef,
  type ProjectRole,
} from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import {
  countMatchingProjects,
  expandProjectFilterStages,
  filterMatchingProjectIds,
} from './project-filter-match.js';
import {
  PROJECT_WORKFLOW_BRIDGE,
  type ProjectWorkflowBridge,
} from '../../workflows/ports/project-workflow-bridge.port.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import {
  ProjectParticipantsRepository,
  type ParticipantSource,
} from '../project-participants.repository.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectTypesRepository } from '../project-types.repository.js';
import { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import { ProjectSchemeUsageService } from '../scheme/project-scheme-usage.service.js';
import { codeOf } from '../project-legacy-fields.js';
import { ProjectsRepository, type ProjectRefRow } from '../projects.repository.js';
import {
  effectiveProjectValues,
  toNodeContext,
  toProjectContext,
  uniqueNodes,
} from './project-reader.mappers.js';
import type {
  NumberProjectContexts,
  ProjectActor,
  ProjectChatReader,
  ProjectReader,
  ProjectViewScope,
} from './project-reader.port.js';

/** TTL кэша множеств видимости (Р3): паттерн feature-flag.service.ts. */
const SCOPE_TTL_MS = 5_000;

/** Бизнес-роль проекта → источники проекции `ProjectParticipant.source`.
 *  `participant` объединяет динамический `task` и ручной `member` (ADR-0030). */
const SOURCES_BY_ROLE: Record<ProjectRole, readonly ParticipantSource[]> = {
  manager: ['manager'],
  assistant: ['assistant'],
  participant: ['task', 'member'],
  observer: ['observer'],
};
const ROLE_BY_SOURCE: Record<ParticipantSource, ProjectRole> = {
  manager: 'manager',
  assistant: 'assistant',
  task: 'participant',
  member: 'participant',
  observer: 'observer',
};

/**
 * Реализация read-портов проектов (ADR-0012). Флаг `projects` выключен —
 * порты нейтральны: пустые множества, refs без строк, проверки пропускают
 * (I10 — задачи и письма не должны зависеть от подъёма модуля).
 */
@Injectable()
export class ProjectReaderProvider implements ProjectReader, ProjectChatReader {
  private readonly scopeCache = new Map<string, { scope: ProjectViewScope; expiresAt: number }>();

  constructor(
    private readonly projects: ProjectsRepository,
    private readonly projectTypes: ProjectTypesRepository,
    private readonly participants: ProjectParticipantsRepository,
    private readonly nodes: ProjectNodesRepository,
    private readonly featureFlags: FeatureFlagService,
    // Формулы типа проекта (#657) — лениво, см. геттер `formulas`.
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Optional() private readonly roleResolver?: ProjectRoleResolverService,
    @Optional() private readonly schemeUsage?: ProjectSchemeUsageService,
    @Optional() @Inject(USER_PROFILE_READER) private readonly userProfiles?: UserProfileReader,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  /** Формульное состояние проектов — лениво (ModuleRef): прямой импорт
   *  CustomFieldsPortsModule дал бы цикл инстанцирования с этим модулем
   *  (реестр формул читает проекты и папки через PROJECT_FORMULA_VALUES).
   *  Паттерн — TaskDeciders (#433, «реестр лениво»). */
  private get formulas(): FormulaCells {
    return this.moduleRef.get(FORMULA_CELLS, { strict: false });
  }

  private async enabled(): Promise<boolean> {
    return this.featureFlags.isEnabled('projects');
  }

  async refsFor(actor: ProjectActor, ids: readonly string[]): Promise<ProjectRef[]> {
    if (ids.length === 0) return [];
    if (!(await this.enabled())) return [];
    // Без кэша: ответ мутации («создал задачу → project в DTO») не должен
    // зависеть от TTL/доставки инвалидации (фиды — кэшированный путь).
    const scope = await this.buildScope(actor);
    const visible = new Set(scope.visibleProjectIds);
    const found = await this.projects.refsByIds([...ids]);
    // Формулы считаются только для видимых строк: невидимый проект не
    // оплачивается чтением своего места (и не раскрывается ничем).
    return this.toRefs(found.filter((ref) => visible.has(ref.id)));
  }

  /**
   * Ссылки с шифром по ЭФФЕКТИВНОМУ значению (#657): шифр — атрибут (Р9 #631),
   * и формула типа проекта считается на чтении, в `customFields` не лежит.
   * Чип обязан показывать то же, что журнал (`ProjectDtoMapper` зовёт тот же
   * `FORMULA_CELLS.stateFor`), иначе в карточке задачи/письма/палитре пусто.
   *
   * Один батч на список id: `places` (тип проекта) отсекает хосты без формул
   * места до чтения записи — N+1 нет. Кэш на батч — внутри stateFor (один
   * снапшот реестра и одна пачка ячеек на вызов).
   *
   * Рекурсии `refsFor → stateFor → record('project') → refsFor` нет: stateFor
   * читает хосты БЕЗ актора, а проверка видимости в RecordValuesProvider
   * включается только при `opts.actor` (формула шифра от актора не зависит).
   */
  private async toRefs(rows: readonly ProjectRefRow[]): Promise<ProjectRef[]> {
    if (rows.length === 0) return [];
    const states = await this.formulas.stateFor(
      'project',
      rows.map((row) => row.id),
      undefined,
      new Map(rows.map((row) => [row.id, row.typeId])),
    );
    return rows.map((row) => ({
      id: row.id,
      // Own-формула материализована писателем в customFields, типовая — только
      // в состоянии чтения; наложение даёт ровно журнальное значение.
      code: codeOf(effectiveProjectValues(row, states.get(row.id))),
      name: row.name,
      color: row.color,
    }));
  }

  /** Singleflight-кэш построения области видимости (#1431): параллельные запросы
   *  колонок канбана или виджетов Главной не дублируют 3 SQL-запроса. */
  private readonly scopeInFlight = new Map<string, Promise<ProjectViewScope>>();
  /** Поколение кэша видимости: растёт при `invalidateScopeCache()` — отсекает гонку inFlight. */
  private scopeEpoch = 0;

  /** Сброс кэша множеств (события project.* меняют состав видимости). */
  invalidateScopeCache(): void {
    this.scopeEpoch += 1;
    this.scopeCache.clear();
    this.scopeInFlight.clear();
  }

  async viewScopeFor(actor: ProjectActor): Promise<ProjectViewScope> {
    if (!(await this.enabled())) return this.hiddenOnlyScope();
    // Ключ включает флаг права на секретные проекты (аудит SEC-18): смена прав
    // пользователя в токене сразу меняет область видимости, не дожидаясь TTL кэша.
    const seeSecret = actor.permissions.includes(Permission.PROJECT_VIEW_SECRET);
    const cacheKey = `${actor.id}:${seeSecret ? '1' : '0'}`;
    const cached = this.scopeCache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.expiresAt > now) return cached.scope;
    const epochAtStart = this.scopeEpoch;
    const inflightKey = `${epochAtStart}:${cacheKey}`;
    const inflight = this.scopeInFlight.get(inflightKey);
    if (inflight) return inflight;
    const request = this.buildScope(actor)
      .then((scope) => {
        // Если за время SQL пришла инвалидация секретного проекта, не сохраняем устаревший снимок.
        if (this.scopeEpoch === epochAtStart) {
          this.scopeCache.set(cacheKey, { scope, expiresAt: Date.now() + SCOPE_TTL_MS });
        }
        return scope;
      })
      .finally(() => {
        this.scopeInFlight.delete(inflightKey);
      });
    this.scopeInFlight.set(inflightKey, request);
    return request;
  }

  /** Без кэша — путь записи значения-ссылки (#646). */
  async freshViewScopeFor(actor: ProjectActor): Promise<ProjectViewScope> {
    if (!(await this.enabled())) return this.hiddenOnlyScope();
    return this.buildScope(actor);
  }

  /**
   * Fail-closed область видимости при выключенном фичефлаге `projects` (SEC-14):
   * секретные проекты остаются в `hiddenProjectIds`, чтобы их задачи и письма
   * не раскрывались при отключении модуля проектов.
   */
  private async hiddenOnlyScope(): Promise<ProjectViewScope> {
    const secretIds = await this.projects.secretProjectIds();
    return { visibleProjectIds: [], hiddenProjectIds: secretIds };
  }

  private async buildScope(actor: ProjectActor, tx?: TransactionClient): Promise<ProjectViewScope> {
    const seeSecret = actor.permissions.includes(Permission.PROJECT_VIEW_SECRET);
    // Параллельное чтение 3 списков вместо 3 последовательных await (#1431).
    const [myProjectIds, openIds, secretIds] = await Promise.all([
      this.projects.participantProjectIds(actor.id, tx),
      this.projects.openProjectIds(tx),
      this.projects.secretProjectIds(tx),
    ]);
    const mine = new Set(myProjectIds);
    const visible = seeSecret
      ? [...new Set([...openIds, ...secretIds])]
      : [...new Set([...openIds, ...myProjectIds])];
    const hidden = seeSecret ? [] : secretIds.filter((id) => !mine.has(id));
    return { visibleProjectIds: visible, hiddenProjectIds: hidden };
  }

  async numberContext(
    projectIds: readonly string[],
    nodeIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<NumberProjectContexts> {
    const seedNodes = await this.nodes.listByIds(nodeIds, tx);
    const seedProjects = await this.projects.numberContext(
      [...new Set([...projectIds, ...seedNodes.map((node) => node.projectId)])],
      tx,
    );
    const allProjects = await this.projects.numberContext(
      seedProjects.map((project) => project.id),
      tx,
    );
    const allNodes = await this.nodes.listByProjects(
      allProjects.map((project) => project.id),
      tx,
    );
    return {
      projects: allProjects.map(toProjectContext),
      nodes: uniqueNodes([...allNodes, ...seedNodes]).map(toNodeContext),
    };
  }

  /** Узкий батч `projectId → typeId` без чтения `custom_fields` и `project_nodes` (#1616). */
  async projectTypesByIds(
    ids: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, string>> {
    if (ids.length === 0 || !(await this.enabled())) return new Map();
    const rows = await this.projects.findTypeIdsByIds(ids, tx);
    return new Map(rows.map((row) => [row.id, row.typeId]));
  }

  async numberHostsOfTypes(
    projectTypeIds: readonly string[],
    nodeKindIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<NumberProjectContexts> {
    const [projects, nodes] = await Promise.all([
      this.projects.listByTypes(projectTypeIds, tx),
      this.nodes.listByKinds(nodeKindIds, tx),
    ]);
    const allProjectIds = [
      ...new Set([
        ...projects.map((project) => project.id),
        ...nodes.map((node) => node.projectId),
      ]),
    ];
    const allProjects = await this.projects.numberContext(allProjectIds, tx);
    const allNodes = await this.nodes.listByProjects(allProjectIds, tx);
    return {
      projects: allProjects.map(toProjectContext),
      nodes: uniqueNodes([...allNodes, ...nodes]).map(toNodeContext),
    };
  }

  async assertTaskProjectVisible(
    actor: ProjectActor,
    projectId: string,
    tx?: TransactionClient,
  ): Promise<void> {
    if (!(await this.enabled())) return;
    // Валидация записи — БЕЗ кэша; при наличии `tx` читаем внутри транзакции (DATA-02).
    const scope = await this.buildScope(actor, tx);
    if (!scope.visibleProjectIds.includes(projectId)) {
      // Без оракула секретности: скрытый и несуществующий — один ответ (Т1).
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
        projectId,
      });
    }
    // Архив — заморозка: новые задачи в архивный проект не создаются (Р1).
    const project = await this.projects.findById(projectId, tx);
    if (!project || project.status === 'archived') {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', {
        projectId,
      });
    }
    // В облачном контуре ИИ операции с секретным проектом отклоняются без раскрытия факта его существования.
    if (AiPrivacyContext.shouldExcludeConfidential() && project.visibility !== 'open') {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
        projectId,
      });
    }
  }

  async assertProjectAttachable(projectId: string, tx?: TransactionClient): Promise<void> {
    if (!(await this.enabled())) return;
    const project = await this.projects.findById(projectId, tx);
    if (!project) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
        projectId,
      });
    }
    if (project.status === 'archived') {
      // Архив — заморозка: новых привязок нет (Р1).
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', {
        projectId,
      });
    }
    if (AiPrivacyContext.shouldExcludeConfidential() && project.visibility !== 'open') {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
        projectId,
      });
    }
  }

  async assertMembersAllowed(
    projectId: string,
    userIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<void> {
    if (!(await this.enabled())) return;
    const project = await this.projects.findById(projectId, tx);
    if (!project) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
        projectId,
      });
    }
    if (project.status === 'archived') {
      // Архив — заморозка: новых задач нет (Р1).
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', {
        projectId,
      });
    }
    if (project.visibility !== 'secret') return;
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return;
    const rows = await this.participants.rowsOfProject(projectId, tx);
    // Наблюдатель секретного проекта — только просмотр (Р2): получать задачи
    // (и права правки) он не может; участники для назначения — руководство,
    // member и task-источники.
    const members = new Set(
      rows.filter((row) => row.source !== 'observer').map((row) => row.userId),
    );
    const outsiders = unique.filter((id) => !members.has(id));
    if (outsiders.length > 0) {
      throw new DomainException(
        ErrorCode.PROJECT_TASK_MEMBERS_INVALID,
        'Task members must be project participants (secret project)',
        { projectId, userIds: outsiders },
      );
    }
  }

  async projectTaskRights(
    actorId: string,
    projectId: string,
    tx?: TransactionClient,
  ): Promise<{ supervisor: boolean }> {
    if (!(await this.enabled())) return { supervisor: false };
    return { supervisor: await this.participants.isManagement(projectId, actorId, tx) };
  }

  async lockProject(
    tx: TransactionClient,
    projectId: string,
  ): Promise<{ visibility: 'open' | 'secret'; status: string } | null> {
    if (!(await this.enabled())) return null;
    const row = await this.projects.lockForUpdate(tx, projectId);
    if (!row) return null;
    return { visibility: row.visibility as 'open' | 'secret', status: row.status };
  }

  async lockNodeStructure(tx: TransactionClient, projectId: string): Promise<void> {
    if (!(await this.enabled())) return;
    await this.nodes.lockStructure(tx, projectId);
  }

  async assertNodeAllowed(
    projectId: string,
    nodeId: string,
    tx?: TransactionClient,
  ): Promise<void> {
    if (!(await this.enabled())) return;
    // Архив — заморозка структуры (симметрично loadForStructureManage):
    // задача не переставляется по зафиксированному дереву. Снятие узла
    // (nodeId=null) сюда не приходит — вынос из структуры не блокируется.
    const project = await this.projects.findById(projectId, tx);
    if (project?.status === 'archived') {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', { projectId });
    }
    // Без оракула: чужой проект, чужой узел и несуществующий узел — один
    // ответ (узел структуры не раскрывает соседние проекты).
    const node = await this.nodes.findById(nodeId, tx);
    if (!node || node.projectId !== projectId) {
      throw new DomainException(ErrorCode.PROJECT_NODE_INVALID, 'Node is not available', {
        nodeId,
      });
    }
  }

  async visibilityOf(projectId: string, tx?: TransactionClient): Promise<'open' | 'secret' | null> {
    if (!(await this.enabled())) return null;
    const project = await this.projects.findById(projectId, tx);
    return project ? (project.visibility as 'open' | 'secret') : null;
  }

  /** Место создания (#665): тип проекта — по нему решается «можно ли здесь
   *  создавать записи этого типа». Флаг выключен — нейтрально (I10). */
  async projectTypeOf(
    projectId: string,
    tx?: TransactionClient,
  ): Promise<{ id: string; name: string } | null> {
    if (!(await this.enabled())) return null;
    const project = await this.projects.findById(projectId, tx);
    return project ? { id: project.type.id, name: project.type.name } : null;
  }

  /** Живые типы проектов для модели связей (#857): нейтрален при флаге off. */
  async liveProjectTypeIds(tx?: TransactionClient): Promise<string[]> {
    if (!(await this.enabled())) return [];
    return this.projectTypes.liveProjectTypeIds(tx);
  }

  /** Вид папки задачи (#665): привязка работ к типу папки (поддерживает `tx` для незакоммиченных папок). */
  async nodeKindOf(
    projectId: string,
    nodeId: string,
    tx?: TransactionClient,
  ): Promise<string | null> {
    if (!(await this.enabled())) return null;
    const node = await this.nodes.findById(nodeId, tx);
    return node && node.projectId === projectId ? node.kindId : null;
  }

  /** Роли сотрудника в проектах (#433): источник решающих «роль в проекте». */
  async rolesIn(
    userId: string,
    projectIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Record<string, ProjectRole[]>> {
    if (!(await this.enabled()) || projectIds.length === 0) return {};
    const rows = await this.participants.rolesByProject(tx, userId, projectIds);
    const result: Record<string, ProjectRole[]> = {};
    for (const row of rows) {
      const role = ROLE_BY_SOURCE[row.source];
      const list = (result[row.projectId] ??= []);
      if (!list.includes(role)) list.push(role);
    }
    return result;
  }

  /** Кто держит роль в проекте (#433): адресаты уведомлений. */
  async usersWithRoles(
    projectId: string,
    roles: readonly ProjectRole[],
    tx?: TransactionClient,
  ): Promise<string[]> {
    if (!(await this.enabled()) || roles.length === 0) return [];
    const sources = [...new Set(roles.flatMap((role) => SOURCES_BY_ROLE[role]))];
    return this.participants.userIdsBySources(tx, projectId, sources);
  }

  /** Вычисляет активного сотрудника по именованной роли типа проекта (#38 п.13). */
  async resolveTypeRoleUserId(
    projectId: string,
    roleFieldId: string,
    tx?: TransactionClient,
  ): Promise<string | null> {
    if (!(await this.enabled()) || !this.roleResolver) return null;
    return this.roleResolver.resolveRoleUserId(projectId, roleFieldId, tx);
  }

  /** Схемы типов проектов и видимых проектов, ссылающиеся на тип задачи (#38 п.20). */
  async taskTypeSchemeUsage(
    actor: ProjectActor,
    taskTypeId: string,
  ): Promise<{
    projectTypes: { id: string; name: string }[];
    projects: { id: string; name: string }[];
  }> {
    if (!(await this.enabled()) || !this.schemeUsage) return { projectTypes: [], projects: [] };
    return this.schemeUsage.taskTypeUsage(actor, taskTypeId);
  }

  /**
   * Состояние проектов для модулей «База знаний» и «Отчёты» (#1208, #1466): статус,
   * видимость и название без row lock; поддерживает `tx`. При выключенном флаге `projects`
   * возвращает пустую Map (I10).
   */
  async knowledgeStates(
    projectIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, { status: string; visibility: 'open' | 'secret'; name: string }>> {
    if (projectIds.length === 0 || !(await this.enabled())) return new Map();
    const rows = await this.projects.knowledgeStatesByIds(projectIds, tx);
    return new Map(
      rows.map((row) => [
        row.id,
        {
          status: row.status,
          visibility: row.visibility as 'open' | 'secret',
          name: row.name,
        },
      ]),
    );
  }

  // ===== ProjectChatReader (Р8) =====

  async roster(
    projectId: string,
    tx?: TransactionClient,
  ): Promise<{ managerId: string; managerActive?: boolean; memberIds: string[] } | null> {
    // Флаг `projects` — кэшированный FeatureFlagService (TTL 5 с): при тёплом
    // кэше соединения не занимает; roster под замком читается соединением tx
    // (AUD-022). Остаток: при промахе кэша isEnabled делает быстрый PK-запрос
    // без tx — не чаще раза в 5 с на ключ, принятое ограниченное исключение
    // AUD-022 (не обход прав: флаг off → null → fail-closed распуск состава).
    if (!(await this.enabled())) return null;
    const project = await this.projects.findById(projectId, tx);
    if (!project) return null;
    const rawMemberIds = await this.participants.rosterUserIds(projectId, tx);
    if (!this.userProfiles) {
      return { managerId: project.managerId, managerActive: true, memberIds: rawMemberIds };
    }
    // Деактивированные/удалённые сотрудники не включаются в состав бесед проекта (#1711).
    const allIds = [...new Set([project.managerId, ...rawMemberIds])];
    const activeSet = new Set(await this.userProfiles.filterActiveUserIds(allIds, tx));
    return {
      managerId: project.managerId,
      managerActive: activeSet.has(project.managerId),
      memberIds: rawMemberIds.filter((id) => activeSet.has(id)),
    };
  }

  async canView(projectId: string, actor: ProjectActor): Promise<boolean> {
    if (!(await this.enabled())) return false;
    const project = await this.projects.findById(projectId);
    if (!project) return false;
    if (project.visibility === 'open') return true;
    return (
      (await this.participants.hasRow(projectId, actor.id)) ||
      actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)
    );
  }

  async canPost(projectId: string, actor: ProjectActor, tx?: TransactionClient): Promise<boolean> {
    if (!(await this.enabled())) return false;
    if (actor.permissions.includes(Permission.PROJECT_CHANNEL_POST)) return true;
    return this.participants.isManagement(projectId, actor.id, tx);
  }

  async refs(ids: readonly string[]): Promise<ProjectRef[]> {
    if (ids.length === 0 || !(await this.enabled())) return [];
    return this.toRefs(await this.projects.refsByIds([...ids]));
  }

  /** Видимые актору проекты портфеля (#465): пересечение проектов портфеля
   *  с видимым срезом — секретные чужие проекты никогда не раскрываются. */
  async visibleProjectIdsInPortfolio(actor: ProjectActor, portfolioId: string): Promise<string[]> {
    if (!(await this.enabled())) return [];
    const [scope, ids] = await Promise.all([
      this.viewScopeFor(actor),
      this.projects.idsByPortfolio(portfolioId),
    ]);
    if (ids.length === 0) return [];
    const visible = new Set(scope.visibleProjectIds);
    return ids.filter((id) => visible.has(id));
  }

  /** Проверяет, существует ли активный (неархивный) тип проекта (#638/#469). */
  async isProjectTypeActive(typeId: string): Promise<boolean> {
    if (!(await this.enabled())) return false;
    const type = await this.projectTypes.findActive(typeId);
    return type !== null;
  }

  /** Возвращает ID всех секретных проектов независимо от флага `projects` (fail-closed для защиты ИИ, #1709). */
  async allSecretProjectIds(tx?: TransactionClient): Promise<string[]> {
    return this.projects.secretProjectIds(tx);
  }
  /** Мост маршрутов проектов — лениво через ModuleRef, чтобы не менять конструктор и не плодить циклы DI. */
  private get workflowBridge(): ProjectWorkflowBridge | undefined {
    try {
      return this.moduleRef?.get(PROJECT_WORKFLOW_BRIDGE, { strict: false });
    } catch {
      return undefined;
    }
  }
  /** Число видимых актёру проектов, подходящих под `filterTree` определения атрибута (#1749). */
  async countMatchingFilter(ctx: FilterTreeEvalContext): Promise<number> {
    if (!this.prisma || !(await this.enabled())) return 0;
    const [scope, expandedStages] = await Promise.all([
      this.buildScope(ctx.actor, ctx.tx),
      expandProjectFilterStages(ctx.filterTree, this.workflowBridge),
    ]);
    return countMatchingProjects(this.prisma, scope.visibleProjectIds, ctx, {
      hiddenProjectIds: scope.hiddenProjectIds,
      expandedStages,
    });
  }

  /** Подмножество `projectIds`, видимых актёру и удовлетворяющих `filterTree` (#1749). */
  async filterMatchingIds(
    projectIds: readonly string[],
    ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
  ): Promise<ReadonlySet<string>> {
    if (projectIds.length === 0 || !this.prisma || !(await this.enabled())) return new Set();
    const [scope, expandedStages] = await Promise.all([
      this.buildScope(ctx.actor, ctx.tx),
      expandProjectFilterStages(ctx.filterTree, this.workflowBridge),
    ]);
    return filterMatchingProjectIds(this.prisma, scope.visibleProjectIds, projectIds, ctx, {
      hiddenProjectIds: scope.hiddenProjectIds,
      expandedStages,
    });
  }
}
