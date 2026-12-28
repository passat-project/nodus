/* eslint-disable nodus-internal/max-lines-warn -- единая пара Prisma-where + SQL-предикат видимости задач (#1961): разрез разорвёт синхронность двух веток I11 */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Permission, type AuthUser } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../../core/ports/org-structure.port.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { TaskDeciders } from './task-deciders.service.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';

/** Кто смотрит: id + права (из JWT) + подчинённые по оргструктуре +
 *  множества проектов (Р3: видимые — задачи открытых и моих секретных) +
 *  наборы типов задач с ограниченной видимостью (#437, ADR-0042 п.11). */
export interface Viewer {
  id: string;
  permissions: readonly string[];
  subordinateIds: readonly string[];
  /** Активные сотрудники того же управленческого подразделения (заполняется при наличии
   *  прав `task.view_department` / `task.edit_department` / `task.delete_department`, #1961). */
  departmentPeerIds?: readonly string[];
  visibleProjectIds: readonly string[];
  hiddenProjectIds: readonly string[];
  /** Задачи, где актор — решающий текущего шага (#433). Необязательно:
   *  старые фикстуры и тесты не обязаны заполнять. */
  deciderTaskIds?: readonly string[];
  /** Задачи с ожидающей/возвращённой отметкой сбора (#434): сотрудник не
   *  участник задачи, но обязан видеть карточку, чтобы нажать кнопку. */
  pressTaskIds?: readonly string[];
  /** Типы задач в режиме `restricted`, к которым у смотрящего нет выбранной
   *  роли и прав администратора (#437): закрывают ветки открытого проекта
   *  и `task.view_all`, но не участие, руководителей, решающих и сбор. */
  restrictedTypeIds?: readonly string[];
  /** Типы задач в режиме `restricted`, где у смотрящего ЕСТЬ выбранная роль
   *  или он администратор (#437): открывают все неконфиденциальные задачи
   *  этого типа (вне чужих секретных проектов). */
  typeRoleAllowedTypeIds?: readonly string[];
  /** Признак исключения конфиденциальных задач (облачный ИИ-ассистент, ADR-0044/0050). */
  excludeConfidential?: boolean;
}

function involves(userIds: readonly string[]): Prisma.TaskWhereInput[] {
  return [
    { creatorId: { in: [...userIds] } },
    { assigneeId: { in: [...userIds] } },
    { participants: { some: { userId: { in: [...userIds] } } } },
  ];
}

/** Участие без наблюдателей (постановщик, ответственный, соисполнитель):
 *  используется для права `task.view_department` (#1961, канон Битрикс24). */
function involvesCore(userIds: readonly string[]): Prisma.TaskWhereInput[] {
  return [
    { creatorId: { in: [...userIds] } },
    { assigneeId: { in: [...userIds] } },
    { participants: { some: { userId: { in: [...userIds] }, role: 'coexecutor' } } },
  ];
}

/** Гейт «не из скрытых секретных проектов»: null — скрытых нет, фильтр не
 *  нужен. Ветка `IS NULL` обязательна: SQL `NULL NOT IN (...)` ложен, без
 *  неё задачи без проекта пропадают (ловушка Р3). */
function notHiddenProjectIds(hidden: readonly string[]): Prisma.TaskWhereInput | null {
  if (hidden.length === 0) return null;
  return { OR: [{ projectId: null }, { projectId: { notIn: [...hidden] } }] };
}

/** Гейт «не ограниченный для смотрящего тип задачи» (#437, ADR-0042 п.11):
 *  закрывает ветки открытого проекта и `task.view_all` для приватных типов. */
function notRestrictedTypeIds(
  restricted: readonly string[] | undefined,
): Prisma.TaskWhereInput | null {
  if (!restricted || restricted.length === 0) return null;
  return { typeId: { notIn: [...restricted] } };
}

/**
 * Единственная функция видимости задач (мини-спека #37) — на ВСЕ чтения:
 * список, деталь, ветка, поиск, счётчики, bulk. Видят: участники (постановщик,
 * ответственный, соисполнители, наблюдатели), их руководители по оргструктуре,
 * задачи видимых проектов (открытые + секретные моего участия, #52 Р3),
 * обладатели task.view_all — все задачи, кроме секретных проектов без своего
 * участия (админы секретных не видят, вердикт 29.10). scope=mine — только
 * собственное участие. Подчинённые секретные проекты не раскрывают: их
 * ветка гейтится скрытыми проектами.
 *
 * Конфиденциальные задачи (#461, Р5) видят ТОЛЬКО участники: ветки
 * руководителей, видимых проектов и task.view_all гейтятся
 * `confidential = false`, прямое участие (mine) — нет. Поручения из
 * конфиденциального письма ставит #463; поле до тех пор не пишется.
 */
export function visibleTasksWhere(
  viewer: Viewer,
  scope: 'mine' | 'all',
  opts: { includeDeleted?: boolean } = {},
): Prisma.TaskWhereInput {
  // `includeDeleted` — только для «была видима до удаления» (#631 Р5):
  // плашка «запись удалена» участнику, без оракула для постороннего.
  const alive: Prisma.TaskWhereInput = opts.includeDeleted ? {} : { deletedAt: null };
  const mine = involves([viewer.id]);
  const gate = notHiddenProjectIds(viewer.hiddenProjectIds);
  // Конфиденциальное вне прямого участия не раскрывается ни оргструктурой,
  // ни проектом, ни task.view_all (#461, Р5; вердикт В3 — «никто, даже админ»).
  const openOnly: Prisma.TaskWhereInput = { confidential: false };
  // Прямое участие в задаче закрытого проекта (#1794):
  // - при облачном ИИ (`excludeConfidential`) закрытые проекты режутся всегда;
  // - обычный сотрудник видит активную (`systemState !== 'closed'`) задачу
  //   закрытого проекта, где он прямой участник, но после закрытия задачи
  //   (или удаления из проекта) доступ к закрытым задачам прекращается.
  const directProjectGate: Prisma.TaskWhereInput | null = !gate
    ? null
    : viewer.excludeConfidential
      ? gate
      : { OR: [gate, { systemState: { not: 'closed' } }] };
  const mineParts: Prisma.TaskWhereInput[] = [{ OR: mine }];
  if (directProjectGate) mineParts.push(directProjectGate);
  if (viewer.excludeConfidential) mineParts.push(openOnly);
  const mineGated: Prisma.TaskWhereInput =
    mineParts.length === 1 ? mineParts[0]! : { AND: mineParts };
  // Участник сбора (#434): карточка нужна, чтобы нажать свою кнопку. Явный
  // источник может быть и вне ролей задачи; скрытый секретный проект закрыт
  // той же щелью. В «Мои задачи» ветка тоже нужна — иначе внешний сотрудник
  // не найдёт запрос, пока идёт сбор.
  const pressIds = viewer.pressTaskIds ?? [];
  // Внешний участник сбора видит карточку для нажатия, но конфиденциальная
  // задача (#461) остаётся только участникам — свою видимость они получают
  // веткой mineGated, а не этой щелью.
  const pressBranch: Prisma.TaskWhereInput | null =
    pressIds.length > 0
      ? { AND: [{ id: { in: [...pressIds] } }, openOnly, ...(gate ? [gate] : [])] }
      : null;
  if (scope === 'mine') {
    return pressBranch ? { ...alive, OR: [mineGated, pressBranch] } : { ...alive, ...mineGated };
  }
  const or: Prisma.TaskWhereInput[] = [mineGated];
  // Решающий видит задачу, даже не участвуя (#433): только не конфиденциальную
  // и не из скрытого секретного проекта — те же гейты, что у руководителей.
  const deciderIds = viewer.deciderTaskIds ?? [];
  const deciderBranch: Prisma.TaskWhereInput | null =
    deciderIds.length > 0
      ? { AND: [{ id: { in: [...deciderIds] } }, openOnly, ...(gate ? [gate] : [])] }
      : null;
  const restrictedGate = notRestrictedTypeIds(viewer.restrictedTypeIds);
  const typeAllowed = viewer.typeRoleAllowedTypeIds ?? [];
  const typeRoleBranch: Prisma.TaskWhereInput | null =
    typeAllowed.length > 0
      ? { AND: [{ typeId: { in: [...typeAllowed] } }, openOnly, ...(gate ? [gate] : [])] }
      : null;
  if (viewer.subordinateIds.length > 0) {
    const subordinateTasks: Prisma.TaskWhereInput = { OR: involves(viewer.subordinateIds) };
    // Подчинённый — участник секретного проекта не раскрывает его задачи
    // начальнику: ветка гейтится скрытыми проектами (Т1) и конфиденциальными.
    or.push({ AND: [subordinateTasks, openOnly, ...(gate ? [gate] : [])] });
  }
  if (
    viewer.permissions.includes(Permission.TASK_VIEW_DEPARTMENT) &&
    !viewer.permissions.includes(Permission.TASK_VIEW_ALL) &&
    viewer.departmentPeerIds &&
    viewer.departmentPeerIds.length > 0
  ) {
    // Право «Видеть задачи своего отдела» (#1961): только постановщик, ответственный
    // или соисполнитель из отдела актора; конфиденциальные, чужие секретные проекты
    // и ограниченные типы (`restricted`) закрыты.
    or.push({
      AND: [
        { OR: involvesCore(viewer.departmentPeerIds) },
        openOnly,
        ...(gate ? [gate] : []),
        ...(restrictedGate ? [restrictedGate] : []),
      ],
    });
  }
  if (viewer.visibleProjectIds.length > 0) {
    or.push({
      AND: [
        { projectId: { in: [...viewer.visibleProjectIds] } },
        openOnly,
        ...(restrictedGate ? [restrictedGate] : []),
      ],
    });
  }
  if (typeRoleBranch) or.push(typeRoleBranch);
  if (deciderBranch) or.push(deciderBranch);
  if (pressBranch) or.push(pressBranch);
  if (viewer.permissions.includes(Permission.TASK_VIEW_ALL)) {
    // Не ранний return: task.view_all не открывает чужие секретные проекты
    // (Т1), конфиденциальные задачи (#461) и ограниченные типы (#437, кроме
    // администратора — для него restrictedGate пуст).
    const restParts: Prisma.TaskWhereInput[] = [];
    if (gate) restParts.push(gate);
    restParts.push(openOnly);
    if (restrictedGate) restParts.push(restrictedGate);
    const rest: Prisma.TaskWhereInput = restParts.length === 1 ? openOnly : { AND: restParts };
    // При наличии restrictedGate ветка подчинённых и выбранных ролей нужна и
    // при task.view_all: начальник с view_all всё равно видит заявки своих
    // подчинённых, а не-админ с выбранной ролью — заявки разрешённого типа.
    const subBranch: Prisma.TaskWhereInput | null =
      restrictedGate && viewer.subordinateIds.length > 0
        ? { AND: [{ OR: involves(viewer.subordinateIds) }, openOnly, ...(gate ? [gate] : [])] }
        : null;
    return {
      ...alive,
      OR: [
        mineGated,
        rest,
        ...(subBranch ? [subBranch] : []),
        ...(typeRoleBranch ? [typeRoleBranch] : []),
        ...(deciderBranch ? [deciderBranch] : []),
        ...(pressBranch ? [pressBranch] : []),
      ],
    };
  }
  return { ...alive, OR: or };
}

// ===== SQL-эквивалент той же видимости (#435) =====
//
// Ext-списки (фильтр/сортировка/группировка/итоги) считают на сервере по
// всей выборке — Prisma orderBy по JSONB-атрибутам не умеет (research
// 27.11), поэтому строки/группы/итоги идут сырым SQL. Видимость ОДНА:
// этот эмиттер — построчный перевод visibleTasksWhere над тем же Viewer;
// меняешь where — правь sql в ТОМ ЖЕ коммите (эквивалентность держат
// тесты task-visibility.test.ts на живой БД).

function involvesSql(t: string, userIds: readonly string[]): Prisma.Sql {
  const ids = [...new Set(userIds)];
  return Prisma.sql`(
    ${Prisma.raw(t)}.creator_id = ANY(${uuidArray(ids)})
    OR ${Prisma.raw(t)}.assignee_id = ANY(${uuidArray(ids)})
    OR EXISTS (
      SELECT 1 FROM task_participants tp
      WHERE tp.task_id = ${Prisma.raw(t)}.id AND tp.user_id = ANY(${uuidArray(ids)})
    )
  )`;
}

/** SQL-эквивалент `involvesCore` (без наблюдателей, #1961). */
function involvesCoreSql(t: string, userIds: readonly string[]): Prisma.Sql {
  const ids = [...new Set(userIds)];
  return Prisma.sql`(
    ${Prisma.raw(t)}.creator_id = ANY(${uuidArray(ids)})
    OR ${Prisma.raw(t)}.assignee_id = ANY(${uuidArray(ids)})
    OR EXISTS (
      SELECT 1 FROM task_participants tp
      WHERE tp.task_id = ${Prisma.raw(t)}.id
        AND tp.role = 'coexecutor'
        AND tp.user_id = ANY(${uuidArray(ids)})
    )
  )`;
}

/** Один bind-параметр `uuid[]` вместо N параметров `ARRAY[$1, ..., $N]` (PERF-06). */
function uuidArray(ids: readonly string[]): Prisma.Sql {
  return Prisma.sql`${[...ids]}::uuid[]`;
}

function notHiddenSql(t: string, hidden: readonly string[]): Prisma.Sql | null {
  if (hidden.length === 0) return null;
  // Ветка IS NULL обязательна: SQL `NULL <> ALL(...)` ложен (ловушка Р3).
  return Prisma.sql`(${Prisma.raw(t)}.project_id IS NULL OR ${Prisma.raw(t)}.project_id <> ALL(${uuidArray(hidden)}))`;
}

/**
 * SQL-WHERE видимости задач — эквивалент visibleTasksWhere(viewer, scope)
 * для запросов ext-списков (#435). `t` — алиас таблицы tasks в запросе.
 */
export function visibleTasksSql(viewer: Viewer, scope: 'mine' | 'all', t = 't'): Prisma.Sql {
  const tbl = Prisma.raw(t);
  const alive = Prisma.sql`${tbl}.deleted_at IS NULL`;
  const gate = notHiddenSql(t, viewer.hiddenProjectIds);
  const directGate = !gate
    ? null
    : viewer.excludeConfidential
      ? gate
      : Prisma.sql`(${gate} OR ${tbl}.system_state <> 'closed')`;
  const mine = involvesSql(t, [viewer.id]);
  const mineConds: Prisma.Sql[] = [mine];
  if (directGate) mineConds.push(directGate);
  if (viewer.excludeConfidential) mineConds.push(Prisma.sql`${tbl}.confidential = false`);
  const mineGated = Prisma.sql`(${Prisma.join(mineConds, ' AND ')})`;
  const pressIds = viewer.pressTaskIds ?? [];
  const pressBranch =
    pressIds.length > 0
      ? Prisma.sql`(${tbl}.id = ANY(${uuidArray(pressIds)}) AND ${tbl}.confidential = false${gate ? Prisma.sql` AND ${gate}` : Prisma.empty})`
      : null;
  if (scope === 'mine') {
    return pressBranch
      ? Prisma.sql`(${alive} AND (${mineGated} OR ${pressBranch}))`
      : Prisma.sql`(${alive} AND ${mineGated})`;
  }
  const restricted = viewer.restrictedTypeIds ?? [];
  const restrictedSql =
    restricted.length > 0
      ? Prisma.sql` AND ${tbl}.type_id <> ALL(${uuidArray(restricted)})`
      : Prisma.empty;
  const or: Prisma.Sql[] = [mineGated];
  if (viewer.subordinateIds.length > 0) {
    const sub = involvesSql(t, viewer.subordinateIds);
    or.push(
      Prisma.sql`(${sub} AND ${tbl}.confidential = false${gate ? Prisma.sql` AND ${gate}` : Prisma.empty})`,
    );
  }
  if (
    viewer.permissions.includes(Permission.TASK_VIEW_DEPARTMENT) &&
    !viewer.permissions.includes(Permission.TASK_VIEW_ALL) &&
    viewer.departmentPeerIds &&
    viewer.departmentPeerIds.length > 0
  ) {
    const dept = involvesCoreSql(t, viewer.departmentPeerIds);
    or.push(
      Prisma.sql`(${dept} AND ${tbl}.confidential = false${gate ? Prisma.sql` AND ${gate}` : Prisma.empty}${restrictedSql})`,
    );
  }
  if (viewer.visibleProjectIds.length > 0) {
    or.push(
      Prisma.sql`(${tbl}.project_id = ANY(${uuidArray(viewer.visibleProjectIds)}) AND ${tbl}.confidential = false${restrictedSql})`,
    );
  }
  const typeAllowed = viewer.typeRoleAllowedTypeIds ?? [];
  if (typeAllowed.length > 0) {
    or.push(
      Prisma.sql`(${tbl}.type_id = ANY(${uuidArray(typeAllowed)}) AND ${tbl}.confidential = false${gate ? Prisma.sql` AND ${gate}` : Prisma.empty})`,
    );
  }
  const deciderIds = viewer.deciderTaskIds ?? [];
  if (deciderIds.length > 0) {
    or.push(
      Prisma.sql`(${tbl}.id = ANY(${uuidArray(deciderIds)}) AND ${tbl}.confidential = false${gate ? Prisma.sql` AND ${gate}` : Prisma.empty})`,
    );
  }
  if (pressBranch) or.push(pressBranch);
  if (viewer.permissions.includes(Permission.TASK_VIEW_ALL)) {
    or.push(
      Prisma.sql`(${tbl}.confidential = false${gate ? Prisma.sql` AND ${gate}` : Prisma.empty}${restrictedSql})`,
    );
  }
  return Prisma.sql`(${alive} AND (${Prisma.join(or, ' OR ')}))`;
}

@Injectable()
export class ViewerResolver {
  constructor(
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    private readonly deciders: TaskDeciders,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
  ) {}

  async resolve(
    user: { id: AuthUser['id']; permissions: readonly string[] },
    opts?: { freshProjects?: boolean },
  ): Promise<Viewer> {
    const excludeConfidential = AiPrivacyContext.shouldExcludeConfidential();
    const projectScopePromise =
      opts?.freshProjects && typeof this.projects.freshViewScopeFor === 'function'
        ? this.projects.freshViewScopeFor(user)
        : this.projects.viewScopeFor(user);
    const hasViewAll = user.permissions.includes(Permission.TASK_VIEW_ALL);
    const hasManageAny = user.permissions.includes(Permission.TASK_MANAGE_ANY);
    const needDeptPeers =
      typeof this.org.departmentColleagueIds === 'function' &&
      !(hasViewAll && hasManageAny) &&
      (user.permissions.includes(Permission.TASK_VIEW_DEPARTMENT) ||
        user.permissions.includes(Permission.TASK_EDIT_DEPARTMENT) ||
        user.permissions.includes(Permission.TASK_DELETE_DEPARTMENT));
    const [
      subordinateIds,
      departmentPeerIds,
      scope,
      deciderTaskIds,
      pressTaskIds,
      typeVis,
      secretProjectIds,
    ] = await Promise.all([
      this.org.subordinateIds(user.id),
      needDeptPeers ? this.org.departmentColleagueIds!(user.id) : Promise.resolve<string[]>([]),
      projectScopePromise,
      this.deciders.taskIdsFor(user.id),
      this.press.waitingRecordIds('task', user.id),
      this.catalog?.taskVisibilityScope
        ? this.catalog.taskVisibilityScope(user.id)
        : Promise.resolve({ restrictedTypeIds: [], allowedRestrictedTypeIds: [] }),
      excludeConfidential && this.projects.allSecretProjectIds
        ? this.projects.allSecretProjectIds()
        : Promise.resolve<string[] | null>(null),
    ]);
    const secretSet = secretProjectIds ? new Set(secretProjectIds) : null;
    const visibleProjectIds = excludeConfidential
      ? secretSet
        ? scope.visibleProjectIds.filter((id) => !secretSet.has(id))
        : []
      : scope.visibleProjectIds;
    const hiddenProjectIds =
      excludeConfidential && secretProjectIds
        ? [...new Set([...scope.hiddenProjectIds, ...secretProjectIds])]
        : scope.hiddenProjectIds;
    return {
      id: user.id,
      permissions: user.permissions,
      subordinateIds,
      ...(departmentPeerIds.length > 0 ? { departmentPeerIds } : {}),
      visibleProjectIds,
      hiddenProjectIds,
      deciderTaskIds,
      pressTaskIds,
      restrictedTypeIds: typeVis.restrictedTypeIds,
      typeRoleAllowedTypeIds: typeVis.allowedRestrictedTypeIds,
      ...(excludeConfidential ? { excludeConfidential: true } : {}),
    };
  }
}
