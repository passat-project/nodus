import { Inject, Injectable } from '@nestjs/common';
import { Permission, type AuthUser, type SearchSourceType } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import {
  KB_VISIBILITY_READER,
  type KbVisibilityReader,
} from '../../core/ports/kb-visibility.port.js';
import {
  CHAT_MEMBERSHIP_READER,
  type ChatMembershipReader,
} from '../chat/membership-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import {
  TASK_VIEWER_READER,
  type TaskSearchScope,
  type TaskViewerReader,
} from '../tasks/ports/task-viewer.port.js';

/** Опции построения pre-filter видимости (сужение по типам `#1431`, БЗ `#1250` и беседе `#1264`). */
export interface SearchVisibilityOptions {
  /** Запрошенные типы поиска (#1431): считаем ACL только для реально нужных доменов. */
  types?: readonly SearchSourceType[];
  /** Фильтр по проекту/бусту требует `projectScope`, даже если ищутся только сообщения/письма. */
  needProjectScope?: boolean;
  /** Запрошенные пользователем UUID баз знаний (пересекаются с доступными ДО SQL). */
  spaceIds?: readonly string[];
  /** Поиск внутри одной беседы: пересекается с `readableConversations` до 1 UUID (#1264). */
  conversationId?: string;
}

/** Контекст pre-filter: SQL по алиасу `doc` + включённые типы. */
export interface SearchVisibility {
  /** SQL-условие видимости строки проекции (алиас таблицы — `doc`). */
  sql: Prisma.Sql;
  enabledTypes: SearchSourceType[];
  /** Эффективные доступные базы знаний после пересечения с запрошенными `spaceIds`. */
  readableKbSpaces: string[];
  /** Видимые зрителю проекты — переиспользуются сервисом для проверки `projectId`/`boostProjectId` (#1395). */
  visibleProjectIds?: readonly string[];
}

/** Типы источников по фичефлагу модуля; сотрудники — ядро (право решает).
 *  Ключи читаются литералами в `enabledTypes`: тест-страж инвентаризации
 *  флагов (#878) видит их наравне с `@RequireFeature`, иначе isEnabled-only
 *  флаг без миграции остался бы незамеченным. */

/**
 * Pre-filter видимости (#952, Р4): наборы берутся у модулей-владельцев
 * портами (никаких копий правил в SQL, кроме формул строки проекции), и
 * применяются ДО ранжирования и лимита — «пустой выдачи после отсева» не
 * бывает. Golden-матрица `test/integration/search.integration.test.ts` сверяет
 * формулы с `visibleTasksWhere`, `canViewLetter`, `readableConversationIds` и
 * `viewScopeFor`.
 *
 * Формулы строки (семантика полей — `search-source.port.ts`):
 * - задача: участие ∪ (не конфиденциальная ∧ (ветка подчинённых ∪ видимый
 *   проект ∪ решающий ∪ сбор отметок ∪ task.view_all)); ветви вне «моего
 *   участия» гейтятся скрытыми секретными проектами — как `visibleTasksWhere`;
 * - письмо: зарегистрированное (или право регистрации) ∧ (не конфиденциальное
 *   или участник/регистратор/адресат/право `correspondence.view_confidential`);
 * - сообщение: только читаемые беседы (членство без hidden ∪ чаты задач, где
 *   пользователь решающий и задача ему видима);
 * - проект: множество видимых проектов; сотрудник: `directory.read`.
 */
@Injectable()
export class SearchVisibilityService {
  constructor(
    private readonly flags: FeatureFlagService,
    @Inject(TASK_VIEWER_READER) private readonly tasks: TaskViewerReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(CHAT_MEMBERSHIP_READER) private readonly chat: ChatMembershipReader,
    @Inject(KB_VISIBILITY_READER) private readonly kb: KbVisibilityReader,
  ) {}

  async build(actor: AuthUser, options: SearchVisibilityOptions = {}): Promise<SearchVisibility> {
    const enabled = await this.enabledTypes();
    // Считаем ACL только для реально запрошенных типов (#1431): поиск внутри чата
    // не гоняет 12+ SQL прав по задачам, проектам и Базе знаний.
    const active =
      options.types && options.types.length > 0
        ? options.types.filter((t) => enabled.includes(t))
        : enabled;
    const needTasks = active.includes('task');
    const needMessages = active.includes('message');
    const needProjects =
      options.needProjectScope === true ||
      needMessages ||
      active.includes('task') ||
      active.includes('project') ||
      active.includes('project_node');
    const needKb = active.includes('kb_page');
    const [taskScope, projectScope, allReadableKbSpaces] = await Promise.all([
      needTasks ? this.tasks.resolve(actor) : Promise.resolve(null),
      needProjects ? this.projects.viewScopeFor(actor) : Promise.resolve(null),
      needKb ? this.kb.readableSpaceIds(actor) : Promise.resolve<string[]>([]),
    ]);
    const hiddenProjectIds = projectScope?.hiddenProjectIds ?? [];
    const readableConversations = needMessages
      ? await this.chat.readableConversationIds(actor.id, {
          hiddenProjectIds,
          enabledDomains: {
            tasks: enabled.includes('task'),
            correspondence: enabled.includes('letter'),
            projects: enabled.includes('project'),
          },
        })
      : [];
    // Пересечение запрошенных `spaceIds` с доступными БЗ строго в pre-filter (#1250):
    // передача чужого UUID никогда не раскрывает недоступную базу знаний.
    const readableKbSpaces =
      options.spaceIds && options.spaceIds.length > 0
        ? intersectIds(allReadableKbSpaces, options.spaceIds)
        : allReadableKbSpaces;
    // При поиске внутри одной беседы не передаём в SQL тысячи лишних conversationId (#1264).
    const scopedConversations = options.conversationId
      ? intersectIds(readableConversations, [options.conversationId])
      : readableConversations;
    const visibleProjectIds = projectScope?.visibleProjectIds ?? [];

    return {
      enabledTypes: enabled,
      readableKbSpaces,
      visibleProjectIds,
      sql: this.buildSql(actor, {
        enabled,
        taskScope,
        visibleProjectIds,
        hiddenProjectIds,
        readableConversations: scopedConversations,
        readableKbSpaces,
      }),
    };
  }

  private async enabledTypes(): Promise<SearchSourceType[]> {
    const [tasks, correspondence, chat, projects, kb] = await Promise.all([
      this.flags.isEnabled('tasks'),
      this.flags.isEnabled('correspondence'),
      this.flags.isEnabled('chat'),
      this.flags.isEnabled('projects'),
      this.flags.isEnabled('kb'),
    ]);
    const enabled: SearchSourceType[] = ['employee'];
    if (tasks) enabled.push('task');
    if (correspondence) enabled.push('letter');
    if (chat) enabled.push('message');
    if (projects) enabled.push('project', 'project_node');
    if (kb) enabled.push('kb_page');
    return enabled;
  }

  private buildSql(
    actor: AuthUser,
    ctx: {
      enabled: SearchSourceType[];
      taskScope: TaskSearchScope | null;
      visibleProjectIds: readonly string[];
      hiddenProjectIds: readonly string[];
      readableConversations: readonly string[];
      readableKbSpaces: readonly string[];
    },
  ): Prisma.Sql {
    const hasDirectoryRead = actor.permissions.includes(Permission.DIRECTORY_READ);
    const canRegister = actor.permissions.includes(Permission.CORRESPONDENCE_REGISTER);
    const canViewConfidential = actor.permissions.includes(
      Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
    );
    const projectVisible = this.uuidIn('doc.project_id', ctx.visibleProjectIds);
    const conversationReadable = this.uuidIn('doc.conversation_id', ctx.readableConversations);
    const kbSpaceReadable = this.uuidIn('doc.space_id', ctx.readableKbSpaces);

    // Скрытые секретные проекты гейтят ветви вне «моего участия» — буквально
    // как `notHiddenProjectIds` в visibleTasksWhere (NULL NOT IN — ловушка).
    const hiddenGate =
      ctx.hiddenProjectIds.length === 0
        ? Prisma.sql`TRUE`
        : Prisma.sql`(doc.project_id IS NULL OR doc.project_id <> ALL(${[...ctx.hiddenProjectIds]}::uuid[]))`;
    const me = Prisma.sql`ARRAY[${actor.id}]::uuid[]`;
    const task = ctx.taskScope;
    const restrictedTypes = task?.restrictedTypeIds ?? [];
    const allowedRestrictedTypes = task?.typeRoleAllowedTypeIds ?? [];
    // Гейт «тип задачи не ограничен для смотрящего» (#437, #1709): строгий fail-closed —
    // записи без `typeId` в JSONB не допускаются при наличии ограниченных типов.
    const taskTypeNotRestricted =
      restrictedTypes.length === 0
        ? Prisma.sql`TRUE`
        : Prisma.sql`((doc.payload->>'typeId') IS NOT NULL AND (doc.payload->>'typeId') <> ALL(${[...restrictedTypes]}::text[]))`;
    const taskTypeRoleAllowed =
      allowedRestrictedTypes.length === 0
        ? Prisma.sql`FALSE`
        : Prisma.sql`((doc.payload->>'typeId') = ANY(${[...allowedRestrictedTypes]}::text[]))`;
    // Прямое участие в активной задаче закрытого проекта (#1794):
    // старые документы без `systemState` в payload не пропускаются (fail-closed).
    const directProjectGate =
      ctx.hiddenProjectIds.length === 0
        ? Prisma.sql`TRUE`
        : Prisma.sql`(${hiddenGate} OR ((doc.payload->>'systemState') IS NOT NULL AND (doc.payload->>'systemState') <> 'closed'))`;
    const taskBranches = task
      ? Prisma.sql`(
          (doc.participant_ids @> ${me} AND ${directProjectGate})
          OR (
            doc.confidential = false
            AND ${hiddenGate}
            AND (
              ${this.uuidIn('doc.source_id', task.deciderTaskIds)}
              OR ${this.uuidIn('doc.source_id', task.pressTaskIds)}
              OR ${this.uuidIn('doc.participant_ids', task.subordinateIds, '&&')}
              OR ${taskTypeRoleAllowed}
              ${task.viewAll ? Prisma.sql`OR ${taskTypeNotRestricted}` : Prisma.empty}
            )
          )
          OR (doc.confidential = false AND ${projectVisible} AND ${taskTypeNotRestricted})
        )`
      : Prisma.sql`FALSE`;

    return Prisma.sql`(
      (doc.acl_kind = 'portal' AND ${hasDirectoryRead ? Prisma.sql`TRUE` : Prisma.sql`FALSE`})
      OR (doc.acl_kind = 'project' AND ${projectVisible})
      OR (doc.acl_kind = 'conversation' AND ${conversationReadable})
      OR (
        doc.acl_kind = 'letter'
        AND (
          (
            doc.registered
            AND (
              doc.confidential = false
              OR ${canViewConfidential ? Prisma.sql`TRUE` : Prisma.sql`FALSE`}
              OR doc.author_id = ${actor.id}::uuid
              OR doc.participant_ids @> ${me}
            )
          )
          OR (
            NOT doc.registered
            AND (
              (
                (doc.payload->>'direction') IS DISTINCT FROM 'outgoing'
                AND ${canRegister ? Prisma.sql`TRUE` : Prisma.sql`FALSE`}
              )
              OR (
                (doc.payload->>'direction') = 'outgoing'
                AND (
                  doc.author_id = ${actor.id}::uuid
                  OR doc.participant_ids @> ${me}
                  -- DATA-21: fail-closed проверка флага draft (записи без явного false считаются черновиками)
                  OR (
                    (doc.payload->>'draft') = 'false'
                    AND (
                      (
                        ${canRegister ? Prisma.sql`TRUE` : Prisma.sql`FALSE`}
                        AND (
                          doc.confidential = false
                          OR (doc.payload->>'awaitingRegistration') = 'true'
                        )
                      )
                      OR (
                        doc.confidential = true
                        AND ${canViewConfidential ? Prisma.sql`TRUE` : Prisma.sql`FALSE`}
                      )
                    )
                  )
                )
              )
            )
          )
        )
      )
      OR (doc.acl_kind = 'task' AND ${taskBranches})
      OR (doc.acl_kind = 'kb' AND ${kbSpaceReadable})
    )`;
  }

  /** `col = ANY($ids)` или FALSE для пустого набора (`op='&&'` — пересечение
   *  массива с массивом: ветка «участник из подчинённых»). */
  private uuidIn(column: string, ids: readonly string[], op: '=' | '&&' = '='): Prisma.Sql {
    if (ids.length === 0) return Prisma.sql`FALSE`;
    const raw = Prisma.raw(column);
    return op === '&&'
      ? Prisma.sql`${raw} && ${this.uuidArray(ids)}`
      : Prisma.sql`${raw} = ANY(${this.uuidArray(ids)})`;
  }

  /** Единый array-параметр `$1::uuid[]` вместо N отдельных bind-параметров (защита от лимита PG 65 535, #1264). */
  private uuidArray(ids: readonly string[]): Prisma.Sql {
    return Prisma.sql`${[...ids]}::uuid[]`;
  }
}

/** Безопасное пересечение разрешённых и запрошенных UUID (сохраняет порядок и уникальность). */
function intersectIds(allowed: readonly string[], requested: readonly string[]): string[] {
  const requestedSet = new Set(requested);
  return allowed.filter((id) => requestedSet.has(id));
}
