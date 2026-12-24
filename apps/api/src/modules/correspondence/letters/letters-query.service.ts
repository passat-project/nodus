import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  AuthUser,
  LetterDetail,
  LetterListItem,
  LetterRef,
  ListLettersQuery,
  Paginated,
  TaskStage,
  UserRef,
} from '@nodus/contracts';
import { z } from 'zod';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { companyDate } from '../../../core/time/company-time.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  CHAT_MEMBERSHIP_READER,
  type ChatMembershipReader,
} from '../../chat/membership-reader.port.js';
import {
  COUNTERPARTY_READER,
  type CounterpartyReader,
} from '../../crm/ports/counterparty-reader.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import {
  SAVED_VIEW_READER,
  type SavedViewReader,
} from '../../views/ports/saved-view-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { canRegisterLetters, canViewLetter, letterAccessOf } from '../access/letter-access.js';
import { LetterOutgoingMailService } from '../mail/letter-outgoing-mail.service.js';
import { resolveLetterDefaultTabs } from './letter-default-tabs.helper.js';
import { LetterAttachedRefsRepository } from './letter-attached-refs.repository.js';
import { LetterDtoMapper } from './letter-dto.mapper.js';
import { LetterHoldersRepository } from './letter-holders.repository.js';
import { loadLetterCardContext, loadLetterCatalogStages } from './letter-query-detail.helper.js';
import {
  boxWhere,
  buildSearchWhere,
  collectRequiresMyAction,
  confidentialityWhere,
  fetchLetterRowsWithLayout,
  filterCloudLetterRows,
  filterVisibleLetterIds,
  outgoingVisibilityWhere,
  secretProjectsExclusionWhere,
} from './letter-query-where.js';
import { loadLetterResolvers } from './letter-default-signers.helper.js';
import { LetterRelationsRepository } from './letter-relations.repository.js';
import { LetterThreadingService } from './letter-threading.service.js';
import type { LetterCursor, LetterDetailRow, LetterListRow } from './letter-row.js';
import { LettersRepository, listOrderOf } from './letters.repository.js';

const cursorSchema = z.object({ at: z.string().min(1), id: z.uuid() });

/** Поиск по корреспонденту: сколько контрагентов подмешивать в OR (штат ~сотни). */
const SEARCH_COUNTERPARTIES = 50;

/**
 * Чтения писем (#55; #56 — конверт, связи «ответ на», подсказки): «Новые»,
 * «Входящие», «Исходящие», карточка и адресаты «Принимают решения».
 * Видимость — одна функция `letter-access.ts` (Р7): незарегистрированное
 * письмо чужому — 404, `box=new` без права — 403. Надгробия спама (Р13) не
 * видны ни в списках, ни в карточке — дедуп приёма читает их мимо репозитория.
 */
@Injectable()
export class LettersQueryService {
  constructor(
    private readonly repo: LettersRepository,
    private readonly attached: LetterAttachedRefsRepository,
    private readonly mapper: LetterDtoMapper,
    private readonly threading: LetterThreadingService,
    @Inject(COUNTERPARTY_READER) private readonly counterparties: CounterpartyReader,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(FORMULA_CELLS) private readonly formulas: FormulaCells,
    @Inject(TASK_ORIGIN_READER) private readonly origins: TaskOriginReader,
    private readonly holders: LetterHoldersRepository,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    @Optional() private readonly relations?: LetterRelationsRepository,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
    @Optional() private readonly outgoingMail?: LetterOutgoingMailService,
    @Optional()
    @Inject(CHAT_MEMBERSHIP_READER)
    private readonly chatMembership?: ChatMembershipReader,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional() @Inject(REGISTRY_READER) private readonly registries?: RegistryReader,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async list(user: AuthUser, q: ListLettersQuery): Promise<Paginated<LetterListItem>> {
    if (q.box === 'new' && !canRegisterLetters(user)) {
      throw DomainException.forbidden('Letter registration permission required');
    }
    const excludeConfidential = AiPrivacyContext.shouldExcludeConfidential();
    const secretProjectFilter = excludeConfidential ? await this.excludeSecretProjectsWhere() : [];
    const baseWhere = [
      boxWhere(q),
      ...(q.counterpartyId ? [{ counterpartyId: q.counterpartyId }] : []),
      ...(q.box === 'outgoing' ? [outgoingVisibilityWhere(user)] : []),
      ...(excludeConfidential
        ? [{ confidential: false }]
        : q.box === 'new'
          ? []
          : [confidentialityWhere(user)]),
      ...secretProjectFilter,
    ];
    const axis = listOrderOf(q.box);
    const after = q.cursor ? (decodeCursor(q.cursor, cursorSchema) as LetterCursor) : undefined;
    const rows = await fetchLetterRowsWithLayout(q.search, after, q.limit, async (s, c, lim) =>
      this.repo.list({ AND: [...baseWhere, ...(await this.searchWhere(s))] }, axis, c, lim),
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: await this.pageItems(user, page),
      nextCursor:
        rows.length > q.limit && last
          ? encodeCursor({ at: last[axis]!.toISOString(), id: last.id })
          : null,
    };
  }

  /** DTO страницы писем (#435, #465: общий конвейер гидратации списка и ext-пути). */
  async pageItems(
    user: AuthUser,
    rows: readonly LetterListRow[],
    opts?: { registrarStageIds?: ReadonlySet<string> },
  ): Promise<LetterListItem[]> {
    const ids = rows.map((row) => row.id);
    const [counts, viewed, replyTos, repliesByLetter, held, unreadChat] = await Promise.all([
      this.repo.attachmentCounts(ids),
      this.repo.viewedLetterIds(user.id, ids),
      this.visibleReplyTos(user, ids),
      this.visibleReplies(user, ids),
      typeof this.holders.heldLetterIds === 'function'
        ? this.holders.heldLetterIds(user.id, ids)
        : Promise.resolve(new Set<string>()),
      this.chatMembership?.unreadLetterIds
        ? this.chatMembership.unreadLetterIds(user.id, ids)
        : Promise.resolve(new Set<string>()),
    ]);
    const requiresMyAction = collectRequiresMyAction(user, rows, held, opts?.registrarStageIds);
    return this.mapper.toListItems(rows, counts, user, replyTos, viewed, {
      repliesByLetter,
      requiresMyAction,
      unreadChat,
    });
  }

  /** Карточка: видимость → права → DTO (ссылки и файлы только видимому). */
  async detail(
    user: AuthUser,
    id: string,
    today: string = companyDate(new Date()),
  ): Promise<LetterDetail> {
    const row = await this.visibleRow(user, id);
    const participants = await this.repo.participants(id);
    const isParticipant =
      participants.some((p) => p.userId === user.id) || row.addresseeId === user.id;
    const isDiscussionMember = participants.some(
      (p) => p.userId === user.id && p.role === 'participant',
    );
    const [attachments, attachedRefs] = await Promise.all([
      this.repo.attachments(id),
      this.attached.attachedRefs(id),
    ]);
    const ctx = await loadLetterCardContext(user, row, today, {
      repo: this.repo,
      threading: this.threading,
      counterparties: this.counterparties,
      profiles: this.profiles,
      formulas: this.formulas,
      origins: this.origins,
      holders: this.holders,
      press: this.press,
      customFields: this.customFields,
      outgoingMail: this.outgoingMail,
      visibleIds: (u, ids) => this.visibleIds(u, ids),
      visibleReplies: (u, ids) => this.visibleReplies(u, ids),
    });
    const detail = await this.mapper.toDetail(
      ctx.effectiveRow,
      attachments,
      letterAccessOf(user, row, isParticipant, isDiscussionMember),
      user,
      {
        ...ctx.extra,
        attachedRefs,
        participants,
      },
    );
    // Скрытый проект письма (пользователь не состоит в секретном проекте):
    // закрываем `canJoin`, не раскрывая факт существования проекта.
    const projectHidden = row.projectId !== null && detail.project === null;
    const access = projectHidden ? { ...detail.access, canJoin: false } : detail.access;
    // Передаём только видимый зрителю `detail.project?.id`, чтобы не раскрывать привязку к секретному проекту (Т1).
    const defaultTabs = await resolveLetterDefaultTabs(
      { typeId: row.typeId, projectId: detail.project?.id ?? null },
      user,
      { catalog: this.catalog, registries: this.registries, savedViews: this.savedViews },
    );
    return {
      ...detail,
      access,
      press: ctx.press,
      defaultTabs,
      ...(ctx.formulas ? { customFieldFormulas: ctx.formulas.formulas } : {}),
    };
  }

  /** Письмо, видимое сотруднику, или 404 (невидимое = «не найдено», Р7).
   *  При передаче `tx` чтение выполняется строго внутри транзакции. */
  async visibleRow(user: AuthUser, id: string, tx?: TransactionClient): Promise<LetterDetailRow> {
    const row = await this.repo.findDetailById(id, tx);
    if (!row || row.deletedAt !== null) throw DomainException.notFound('Letter not found');
    if (AiPrivacyContext.shouldExcludeConfidential()) {
      if (row.confidential) throw DomainException.notFound('Letter not found');
      if (row.projectId && (await this.isSecretProject(row.projectId, tx))) {
        throw DomainException.notFound('Letter not found');
      }
    }
    const needMembers = row.confidential || row.direction === 'outgoing';
    const participants = needMembers
      ? new Set((await this.repo.participants(id, tx)).map((participant) => participant.userId))
      : undefined;
    if (!canViewLetter(user, row, participants)) {
      throw DomainException.notFound('Letter not found');
    }
    return row;
  }

  /** Блокировка строки письма `FOR UPDATE` с повторной проверкой видимости в той же tx. */
  async lockVisibleRow(
    tx: TransactionClient,
    user: AuthUser,
    id: string,
  ): Promise<LetterDetailRow> {
    await this.repo.lock(tx, id);
    return this.visibleRow(user, id, tx);
  }

  /** Чтение актуальной строки письма внутри транзакции без фильтра видимости
   *  (для маршрутизации событий после изменения адресата/реквизитов). */
  findDetailInTx(id: string, tx: TransactionClient): Promise<LetterDetailRow | null> {
    return this.repo.findDetailById(id, tx);
  }

  /** Зарегистрированные не-аннулированные ответы на письма страницы (#464). */
  private async visibleReplies(
    user: AuthUser,
    letterIds: readonly string[],
  ): Promise<Map<string, LetterRef[]>> {
    if (!this.relations || letterIds.length === 0) return new Map();
    const raw = await this.relations.registeredRepliesOf(letterIds);
    const allIds = [...raw.values()].flat().map((ref) => ref.id);
    if (allIds.length === 0) return new Map();
    const visible = await this.visibleIds(user, allIds);
    const entries = [...raw]
      .map(([parentId, list]) => [parentId, list.filter((ref) => visible.has(ref.id))] as const)
      .filter(([, kept]) => kept.length > 0);
    return new Map(entries);
  }

  /** Бейджи «Ответ на» страницы, отфильтрованные видимостью зрителя (#461). */
  private async visibleReplyTos(
    user: AuthUser,
    letterIds: readonly string[],
  ): Promise<Map<string, LetterRef>> {
    const refs = await this.repo.replyTos(letterIds);
    const visible = await this.visibleIds(
      user,
      [...refs.values()].map((ref) => ref.id),
    );
    return new Map([...refs].filter(([, ref]) => visible.has(ref.id)));
  }

  /** Из переданных писем — видимые сотруднику (один батч на ссылки). */
  async visibleIds(user: AuthUser, letterIds: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await this.repo.visibilityRows([...new Set(letterIds)]);
    const filtered = AiPrivacyContext.shouldExcludeConfidential()
      ? await filterCloudLetterRows(rows, this.projects?.allSecretProjectIds?.bind(this.projects))
      : rows;
    const needIds = filtered
      .filter((row) => row.confidential || row.direction === 'outgoing')
      .map((row) => row.id);
    return filterVisibleLetterIds(user, filtered, await this.repo.participantsOf(needIds));
  }

  /** Проверяет, принадлежит ли `projectId` секретному проекту (fail-closed при отсутствии порта). */
  private async isSecretProject(projectId: string, tx?: TransactionClient): Promise<boolean> {
    if (!this.projects) return true;
    return (
      (await this.projects.knowledgeStates([projectId], tx)).get(projectId)?.visibility !== 'open'
    );
  }

  private excludeSecretProjectsWhere() {
    return secretProjectsExclusionWhere(this.projects?.allSecretProjectIds?.bind(this.projects));
  }

  resolvers(): Promise<UserRef[]> {
    return loadLetterResolvers(this.membership, this.profiles);
  }
  stages(user: AuthUser): Promise<TaskStage[]> {
    return loadLetterCatalogStages(this.catalog, user.id);
  }

  private async searchWhere(search: string | undefined) {
    if (!search) return [];
    return buildSearchWhere(
      search,
      await this.counterparties.searchIds(search, SEARCH_COUNTERPARTIES),
    );
  }
}
