import type { ProjectNodeChatRef, ProjectRef, ProjectRole } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FilterTreeEvalCapability } from '../../../core/ports/filter-tree-eval.port.js';

/**
 * Read-порт проектов для чужих модулей (ADR-0012, #52 Р11): задачи
 * (видимость, валидация привязок, права руководства), корреспонденция
 * (гидратация letter.project), custom-fields (значения-ссылки на проекты),
 * chat (канал проекта). Потребитель не трогает таблицы проектов (I3/I6);
 * реализация — project-reader.provider.ts, экспорт — ProjectsPortsModule.
 *
 * При выключенном флаге `projects` (I10) чтения каталогов/ссылок нейтральны,
 * но проверки привязки и состава закрытых проектов работают fail-closed, а
 * `visibilityOf` и `lock*` обращаются к БД напрямую ради изоляции закрытых проектов. */
export const PROJECT_READER = Symbol('PROJECT_READER');

export interface ProjectActor {
  id: string;
  permissions: readonly string[];
}

/** Множества видимости задач (Р3): OR-ветка и гейт NOT IN. */
export interface ProjectViewScope {
  /** Открытые проекты + секретные участия актёра. */
  visibleProjectIds: string[];
  /** Секретные без участия и без project.view_secret. */
  hiddenProjectIds: string[];
}

/** Проект для места счёта (#630): тип, портфель и значения атрибутов. */
export interface NumberProjectContext {
  id: string;
  name: string;
  typeId: string;
  portfolioId: string | null;
  values: Record<string, unknown>;
  createdAt: Date;
}

/** Папка для места счёта (#630): цепочка предков, вид и значения. */
export interface NumberNodeContext {
  id: string;
  projectId: string;
  parentId: string | null;
  kindId: string;
  name: string;
  values: Record<string, unknown>;
  createdAt: Date;
}

export interface NumberProjectContexts {
  projects: NumberProjectContext[];
  nodes: NumberNodeContext[];
}

export interface ProjectReader extends FilterTreeEvalCapability {
  /** Ссылки проектов, видимых актёру; невидимые — пропущены (без оракула). */
  refsFor(actor: ProjectActor, ids: readonly string[]): Promise<ProjectRef[]>;

  /** Ссылки проектов для карточек/списков задач (#1794): видимые проекты отдают
   *  полную ссылку (`accessible: true`), а закрытые проекты, в которые актор
   *  не входит (внешний участник задачи), отдают ограниченную некликабельную
   *  ссылку (`{ id, name, code: null, color, visibility: 'secret', accessible: false }`). */
  taskProjectRefsFor?(actor: ProjectActor, ids: readonly string[]): Promise<ProjectRef[]>;

  /** Служебные ссылки проектов с эффективным шифром (строго для поисковой индексации без актора, #1774). */
  refs?(ids: readonly string[]): Promise<ProjectRef[]>;

  /** Множества видимости задач актёра; флаг выключен — оба пусты. При передаче `tx`
   *  промах кэша читается в этой же транзакции, без захвата лишнего соединения пула. */
  viewScopeFor(actor: ProjectActor, tx?: TransactionClient): Promise<ProjectViewScope>;

  /** То же без TTL-кэша (#646): путь ЗАПИСИ значения-ссылки не должен
   *  принимать узел проекта, только что ушедшего в секретные, из-за
   *  5-секундного окна кэша (у задач этот путь уже обходит кэш). */
  freshViewScopeFor(actor: ProjectActor): Promise<ProjectViewScope>;

  /** Синхронный сброс локального TTL-кэша видимости после изменения состава/видимости проекта (#2038). */
  invalidateScopeCache?(): void;

  /** Привязка задачи к проекту доступна актёру: проект существует, не в
   *  архиве и виден (открытый/участие/view_secret); иначе — 422 (#432, Р5). */
  assertTaskProjectVisible(
    actor: ProjectActor,
    projectId: string,
    tx?: TransactionClient,
  ): Promise<void>;

  /** Проект пригоден для привязки письма: существует и не в архиве.
   *  Видимость актёра НЕ требуется — служебное действие канцелярии;
   *  DTO фильтрует ссылку по видимости смотрящего (Р13, #52). */
  assertProjectAttachable(projectId: string, tx?: TransactionClient): Promise<void>;

  /** Люди задачи закрытого проекта: все должны состоять в проекте (любой
   *  рабочий источник), иначе 422. Сохраняется для корреспонденции и строгих путей. */
  assertMembersAllowed(
    projectId: string,
    userIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<void>;

  /** Проверка привлечения участников в задачу закрытого проекта (#1794):
   *  - архивный или несуществующий проект → 422;
   *  - открытый проект → без ограничений;
   *  - закрытый проект → участник проекта (`source !== 'observer'`) или
   *    обладатель `project.manage` может назначить/добавить сотрудника вне проекта
   *    (точечный доступ только к этой задаче); внешний участник или наблюдатель
   *    закрытого проекта привлекать новых людей вне проекта НЕ может → 403. */
  assertTaskMembersAllowed?(
    actor: ProjectActor,
    projectId: string,
    userIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<void>;

  /** Может ли актёр управлять составом участников задачи в этом проекте (#1794):
   *  в закрытом проекте — только рабочий участник проекта (`source !== 'observer'`)
   *  или обладатель `project.manage` (внешний участник и наблюдатель — `false`). */
  canActorManageTaskParticipants?(
    actor: ProjectActor,
    projectId: string,
    tx?: TransactionClient,
  ): Promise<boolean>;

  /** Права руководства проекта на задачи (Р12): supervisor — уровень
   *  постановщика на все задачи проекта. */
  projectTaskRights(
    actorId: string,
    projectId: string,
    tx?: TransactionClient,
  ): Promise<{ supervisor: boolean }>;

  /** Узел пригоден задаче этого проекта: существует и принадлежит проекту;
   *  архивный проект — 400 (структура заморожена); иначе — 422
   *  PROJECT_NODE_INVALID без оракула существования (#467). */
  assertNodeAllowed(projectId: string, nodeId: string, tx?: TransactionClient): Promise<void>;

  /** Место создания записи (#665): тип проекта и его название. null — проекта
   *  нет или модуль выключен (нейтрально, I10). */
  projectTypeOf(
    projectId: string,
    tx?: TransactionClient,
  ): Promise<{ id: string; name: string } | null>;

  /** Живые типы проектов (#857, модель связей): свежий тип задачи стартует
   *  неподключённым — настройщик сам подключает его типам проектов. Пусто
   *  при выключенном модуле (нейтрально, I10). */
  liveProjectTypeIds(tx?: TransactionClient): Promise<string[]>;

  /** Вид папки, в которой стоит задача (#665): null — узла нет, он чужой
   *  проекту или модуль выключен. Принадлежность проверяет assertNodeAllowed. */
  nodeKindOf(projectId: string, nodeId: string, tx?: TransactionClient): Promise<string | null>;

  /** Сериализует привязку задачи к узлу с мутациями структуры: тот же
   *  advisory-лок проекта, что create/move/delete узла (#467). Без него
   *  удаление пустого узла и параллельное назначение задачи дают висячий
   *  `tasks.node_id` — задача исчезает из дерева. */
  lockNodeStructure(tx: TransactionClient, projectId: string): Promise<void>;

  /** Блокирует строку узла структуры (`FOR UPDATE`) для сериализации правил автоматизации. */
  lockNode?(tx: TransactionClient, nodeId: string): Promise<void>;

  /** Лок строки проекта на время транзакции задачи (#541): смена видимости
   *  open→secret ждёт коммита, а задача не рождается/не меняет исполнителя
   *  вне состава секретного проекта. Возвращает актуальную видимость. */
  lockProject(
    tx: TransactionClient,
    projectId: string,
  ): Promise<{ visibility: 'open' | 'secret'; status: string } | null>;

  /** Видимость проекта (для гейта выноса задачи и фильтрации аудитории событий секретного проекта). */
  visibilityOf(projectId: string, tx?: TransactionClient): Promise<'open' | 'secret' | null>;

  /** Роли сотрудника в проектах (#433): источник решающих «роль в проекте».
   *  `participant` объединяет `task` и `member`; нет строки — роли нет. */
  rolesIn(
    userId: string,
    projectIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Record<string, ProjectRole[]>>;

  /** Кто держит роль в проекте (#433): обратное направление для адресатов
   *  уведомлений «Ждёт вашего решения». */
  usersWithRoles(
    projectId: string,
    roles: readonly ProjectRole[],
    tx?: TransactionClient,
  ): Promise<string[]>;

  /** Вычисляет активного сотрудника по именованной роли типа проекта (#38 п.13). */
  resolveTypeRoleUserId?(
    projectId: string,
    roleFieldId: string,
    tx?: TransactionClient,
  ): Promise<string | null>;

  /** Схемы типов проектов и видимых проектов, ссылающиеся на тип задачи (#38 п.20). */
  taskTypeSchemeUsage?(
    actor: ProjectActor,
    taskTypeId: string,
  ): Promise<{
    projectTypes: { id: string; name: string }[];
    projects: { id: string; name: string }[];
  }>;

  /** Узкий батч `projectId → typeId` без чтения `custom_fields` и `project_nodes` (#1616). */
  projectTypesByIds?(ids: readonly string[], tx?: TransactionClient): Promise<Map<string, string>>;

  /** Место счёта (#630): проекты и папки (включая всех предков проектов)
   *  со значениями — одним вызовом, без N+1 по задачам/папкам. */
  numberContext(
    projectIds: readonly string[],
    nodeIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<NumberProjectContexts>;

  /** Проекты и папки отмеченных типов (охват и выдача существующим, #630). */
  numberHostsOfTypes(
    projectTypeIds: readonly string[],
    nodeKindIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<NumberProjectContexts>;

  /** Видимые актору проекты указанного портфеля (#465: фильтр журнала писем по портфелю). */
  visibleProjectIdsInPortfolio?(actor: ProjectActor, portfolioId: string): Promise<string[]>;

  /** Состояние проектов для модулей «База знаний» и «Отчёты» без row lock (#1208, #1466):
   *  видимость, статус (заморозка архива) и название. Поддерживает `tx` для вызовов
   *  внутри интерактивных транзакций. Пустая Map при выключенном `projects`. */
  knowledgeStates(
    projectIds: readonly string[],
    tx?: TransactionClient,
    opts?: { lockForShare?: boolean },
  ): Promise<Map<string, { status: string; visibility: 'open' | 'secret'; name: string }>>;

  /** Активен ли тип проекта с указанным id (для проверки доступа к `type_default` спискам типа проекта, #638/#469). */
  isProjectTypeActive?(typeId: string): Promise<boolean>;

  /** Все ID секретных проектов (`visibility = 'secret'`) независимо от прав актёра и флага `projects` (fail-closed для ИИ-поиска, #1709). */
  allSecretProjectIds?(tx?: TransactionClient): Promise<string[]>;
}

/** Краткое состояние проекта-участия для вкладки «Проекты» мессенджера (#456, #1510). */
export interface ProjectChatUserState {
  id: string;
  name: string;
  code: string | null;
  color: string;
  /** Значок типа проекта (`ProjectType.icon`, реестр `processTypeIconSchema`). */
  icon?: string;
  closed: boolean;
  hasFolders: boolean;
  /** Число уникальных участников проекта (для панели «О проекте», #1510). */
  membersCount?: number;
}

/**
 * Read-порт проектов для чата (Р8, #456): канал проекта `type='project_channel'`,
 * общий чат `project_chat`, ленивые чаты папок `project_node` и вкладка «Проекты».
 */
export const PROJECT_CHAT_READER = Symbol('PROJECT_CHAT_READER');

export interface ProjectChatReader {
  /** Состав roster'а канала: уникальные участники всех источников +
   *  руководитель; null — проекта нет. `tx` — чтение под блокировкой в
   *  транзакции синхронизации канала: тем же соединением, второе соединение
   *  пула не занимается (AUD-022); без `tx` — своё соединение (чтение до tx). */
  roster(
    projectId: string,
    tx?: TransactionClient,
  ): Promise<{ managerId: string; managerActive?: boolean; memberIds: string[] } | null>;

  /** Проект виден акту (участие или view_secret) — открытие канала. */
  canView(projectId: string, actor: ProjectActor): Promise<boolean>;

  /** Право публикации в канал: руководство проекта или project.channel.post. */
  canPost(projectId: string, actor: ProjectActor, tx?: TransactionClient): Promise<boolean>;

  /** Служебное название проекта для заголовка его собственного канала/чата (только после проверки доступа к беседе проекта). */
  projectTitleForChat?(projectId: string): Promise<string | null>;

  /** Проекты, в которых пользователь является участником (для вкладки «Проекты», #456). */
  userProjectStates?(userId: string): Promise<ProjectChatUserState[]>;

  /** Сведения о папке структуры проекта для ленивого чата `project_node` (#456). */
  nodeInfo?(
    projectId: string,
    nodeId: string,
    tx?: TransactionClient,
  ): Promise<ProjectNodeChatRef | null>;

  /** Батч-чтение сведений о папках структуры по id (для `ConversationItemMapper` и «Ленты», #456). */
  nodeRefs?(nodeIds: readonly string[]): Promise<ProjectNodeChatRef[]>;

  /** Признаки закрытия и архивности проекта (для `entity_closed` и гвардов записи, #456). */
  projectStatus?(
    projectId: string,
    tx?: TransactionClient,
  ): Promise<{ closed: boolean; archived: boolean } | null>;

  /** Единый замок `projects FOR UPDATE` → `pg_advisory_xact_lock('nodus:project_nodes:' || projectId)` (#456, Р9). */
  lockNodeStructureForChat?(
    projectId: string,
    tx: TransactionClient,
  ): Promise<{ status: string; archived: boolean } | null>;
}
