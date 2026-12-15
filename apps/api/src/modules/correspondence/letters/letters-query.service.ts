import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  AuthUser,
  CustomFieldValues,
  LetterDetail,
  LetterListItem,
  LetterRef,
  ListLettersQuery,
  Paginated,
  StageColor,
  StageOutcome,
  TaskStage,
  TaskSystemState,
  UserRef,
} from '@nodus/contracts';
import { z } from 'zod';

import { DomainException } from '../../../core/errors/domain-exception.js';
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
import {
  boxWhere,
  buildSearchWhere,
  collectRequiresMyAction,
  confidentialityWhere,
  filterVisibleLetterIds,
  outgoingVisibilityWhere,
} from './letter-query-where.js';
import { loadCompanyDefaultSigners, loadLetterResolvers } from './letter-default-signers.helper.js';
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
    // Поручения письма (#463): связь «поручение ← письмо» читается только
    // портом задач (I3) — карточке нужен признак «проект заперт».
    @Inject(TASK_ORIGIN_READER) private readonly origins: TaskOriginReader,
    // Держатели «требует моего действия» (#463, ADR-0026 п.2) — проекция
    // движка, карточка читает её как есть.
    private readonly holders: LetterHoldersRepository,
    // Сбор отметок письма (#463): раунд карточки — порт цикла движка.
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    // Ответы «Ответ: Исх-…» (#464) — батчевое чтение связей reply_to.
    @Optional() private readonly relations?: LetterRelationsRepository,
    // Значение компании «Подписанты исходящих» (#464).
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
    // Готовность почтовой отправки для карточки исходящего (#464).
    @Optional() private readonly outgoingMail?: LetterOutgoingMailService,
    // Непрочитанные сообщения в беседах писем для индикатора «Новое в чате» (#465).
    @Optional()
    @Inject(CHAT_MEMBERSHIP_READER)
    private readonly chatMembership?: ChatMembershipReader,
    // Закреплённые типом вкладки карточки письма и права их источников (#637).
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional() @Inject(REGISTRY_READER) private readonly registries?: RegistryReader,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
  ) {}

  async list(user: AuthUser, q: ListLettersQuery): Promise<Paginated<LetterListItem>> {
    if (q.box === 'new' && !canRegisterLetters(user)) {
      throw DomainException.forbidden('Letter registration permission required');
    }
    const where = {
      AND: [
        boxWhere(q),
        ...(q.counterpartyId ? [{ counterpartyId: q.counterpartyId }] : []),
        // Незарегистрированные исходящие видят только их участники (#464).
        ...(q.box === 'outgoing' ? [outgoingVisibilityWhere(user)] : []),
        // Конфиденциальные вне круга зрителя строки не дают (#461, Р4).
        ...(q.box === 'new' ? [] : [confidentialityWhere(user)]),
        ...(await this.searchWhere(q.search)),
      ],
    };
    const after = q.cursor ? (decodeCursor(q.cursor, cursorSchema) as LetterCursor) : undefined;
    const rows = await this.repo.list(where, listOrderOf(q.box), after, q.limit);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    const axis = listOrderOf(q.box);
    return {
      items: await this.pageItems(user, page),
      nextCursor:
        rows.length > q.limit && last
          ? encodeCursor({ at: last[axis]!.toISOString(), id: last.id })
          : null,
    };
  }

  /** DTO страницы писем (#435, #465: общий конвейер гидратации списка и ext-пути):
   * счётчики файлов, личный «я открывал», бейджи «Ответ на …» / «Ответ: Исх-…»,
   * признак «требует моего действия» и индикатор «Новое в чате». */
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

  /** Карточка: видимость → права → DTO (ссылки и файлы только видимому).
   *  Подсказки (#56) — динамика чтения: контакт могут завести позже (Р6),
   *  тема меняется правкой — ничего не копим в письме. */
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
    const attachments = await this.repo.attachments(id);
    const attachedRefs = await this.attached.attachedRefs(id);
    const linked = await this.repo.replyTo(id);
    // Связь «ответ на» конфиденциальное письмо вне участия не раскрывает:
    // номер и тема цели — тот же секрет, что карточка (#461, Р4).
    const replyTo =
      linked && (await this.visibleIds(user, [linked.id])).has(linked.id) ? linked : null;
    const replies = (await this.visibleReplies(user, [id])).get(id) ?? [];
    const suggestion =
      linked || row.registeredAt || row.direction === 'outgoing'
        ? null
        : await this.threading.suggestionBySubject(row.subject, today);
    const [replySuggestion, counterpartySuggestion] = await Promise.all([
      suggestion && (await this.visibleIds(user, [suggestion.id])).has(suggestion.id)
        ? suggestion
        : null,
      row.counterpartyId || !row.mailFromAddress
        ? Promise.resolve(null)
        : this.counterpartySuggestionOf(row.mailFromAddress),
    ]);
    // Формульные ячейки (#632, Р9/Р6): значения формул типа/вида считаются
    // на чтении и подмешиваются в карту значений ДО сборки DTO — ссылки
    // значений гидрируются уже по эффективным значениям.
    const formulas = (
      await this.formulas.stateFor('letter', [id], undefined, new Map([[id, row.typeId]]), user)
    ).get(id);
    const effectiveRow: LetterDetailRow = formulas
      ? {
          ...row,
          customFields: { ...((row.customFields ?? {}) as CustomFieldValues), ...formulas.values },
        }
      : row;
    // Поручения письма (#463): после первого созданного проекта не сменить —
    // признак карточки считает порт задач, не таблицы (I3).
    const projectLocked = (await this.origins.countCreatedFrom({ kind: 'letter', id })) > 0;
    // Держатели «требует моего действия» (#463, ADR-0026 п.2): проекция движка,
    // пересчитывается обработчиками событий; карточка только читает.
    const awaiting = (await this.holders.holdersOf([id])).get(id) ?? [];
    // Раунд сбора «Кнопку жмут несколько» (#463, «Ознакомлен»; #464, «Согласовать»/«Подписать»):
    // управляет расписавший, канцелярия или автор исходящего.
    const press = await this.press.viewForRecord(
      'letter',
      id,
      row.stageId,
      user.id,
      canRegisterLetters(user) ||
        row.resolverId === user.id ||
        (row.direction === 'outgoing' && row.createdBy === user.id),
    );
    const [mailSendConfigured, defaultSigners] =
      row.direction === 'outgoing'
        ? await Promise.all([
            this.outgoingMail ? this.outgoingMail.canSend() : Promise.resolve(false),
            loadCompanyDefaultSigners(this.customFields, this.profiles),
          ])
        : [false, []];
    const detail = await this.mapper.toDetail(
      effectiveRow,
      attachments,
      letterAccessOf(user, row, isParticipant, isDiscussionMember),
      user,
      {
        replyTo,
        replies,
        replySuggestion,
        counterpartySuggestion,
        attachedRefs,
        participants,
        awaiting,
        projectLocked,
        mailSendConfigured,
        defaultSigners,
      },
    );
    // Закреплённые типом вкладки карточки письма фильтруются на сервере по правам источников (#637).
    // Передаём только видимый зрителю `detail.project?.id`, чтобы не раскрывать привязку к секретному проекту (Т1).
    const defaultTabs = await resolveLetterDefaultTabs(
      { typeId: row.typeId, projectId: detail.project?.id ?? null },
      user,
      { catalog: this.catalog, registries: this.registries, savedViews: this.savedViews },
    );
    // Раунд сбора подмешивает сервис: маппер не ходит в порты движка.
    return {
      ...detail,
      press,
      defaultTabs,
      ...(formulas ? { customFieldFormulas: formulas.formulas } : {}),
    };
  }

  /** Письмо, видимое сотруднику, или 404 (невидимое = «не найдено», Р7).
   *  У конфиденциального и исходящего состав участников читается ДО проверки. */
  async visibleRow(user: AuthUser, id: string): Promise<LetterDetailRow> {
    const row = await this.repo.findDetailById(id);
    if (!row || row.deletedAt !== null) throw DomainException.notFound('Letter not found');
    const needMembers = row.confidential || row.direction === 'outgoing';
    const participants = needMembers
      ? new Set((await this.repo.participants(id)).map((participant) => participant.userId))
      : undefined;
    if (!canViewLetter(user, row, participants)) {
      throw DomainException.notFound('Letter not found');
    }
    return row;
  }

  /** Зарегистрированные не-аннулированные ответы на письма страницы (#464). */
  private async visibleReplies(
    user: AuthUser,
    letterIds: readonly string[],
  ): Promise<Map<string, LetterRef[]>> {
    if (!this.relations || letterIds.length === 0) return new Map();
    const raw = await this.relations.registeredRepliesOf(letterIds);
    const allReplyIds = [...raw.values()].flat().map((ref) => ref.id);
    if (allReplyIds.length === 0) return new Map();
    const visible = await this.visibleIds(user, allReplyIds);
    const result = new Map<string, LetterRef[]>();
    for (const [parentId, list] of raw) {
      const kept = list.filter((ref) => visible.has(ref.id));
      if (kept.length > 0) result.set(parentId, kept);
    }
    return result;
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

  /** Из переданных писем — видимые сотруднику (конфиденциальные и исходящие —
   *  по участникам; надгробия не видны). Один батч на ссылки. */
  async visibleIds(user: AuthUser, letterIds: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await this.repo.visibilityRows([...new Set(letterIds)]);
    const needMembersIds = rows
      .filter((row) => row.confidential || row.direction === 'outgoing')
      .map((row) => row.id);
    const participants = await this.repo.participantsOf(needMembersIds);
    return filterVisibleLetterIds(user, rows, participants);
  }

  /** Подстановка по адресу отправителя (Р6, В2): ровно один активный
   *  контакт — пара контрагент+подписант; 0 или ≥2 — подсказки нет. */
  private async counterpartySuggestionOf(
    fromAddress: string,
  ): Promise<{ counterpartyId: string; signerId: string } | null> {
    const found = await this.counterparties.findContactsByEmail(fromAddress);
    return found.length === 1
      ? { counterpartyId: found[0]!.counterpartyId, signerId: found[0]!.contactId }
      : null;
  }

  /** «Принимают решения» (#55): активные держатели `correspondence.resolve`. */
  resolvers(): Promise<UserRef[]> {
    return loadLetterResolvers(this.membership, this.profiles);
  }

  /** Каталог живых стадий писем из `PROCESS_CATALOG_READER` (#1319). */
  async stages(user: AuthUser): Promise<TaskStage[]> {
    if (!this.catalog) return [];
    const entries = await this.catalog.stagesCatalog({
      category: 'letter',
      viewerId: user.id,
    });
    return entries.map((stage) => ({
      id: stage.id,
      name: stage.name,
      order: stage.sortOrder,
      systemState: stage.systemState as TaskSystemState,
      color: stage.color as StageColor,
      ...(stage.outcome ? { outcome: stage.outcome as StageOutcome } : {}),
      typeId: stage.typeId,
      typeName: stage.typeName,
    }));
  }

  private async searchWhere(search: string | undefined) {
    if (!search) return [];
    const counterpartyIds = await this.counterparties.searchIds(search, SEARCH_COUNTERPARTIES);
    return buildSearchWhere(search, counterpartyIds);
  }
}
