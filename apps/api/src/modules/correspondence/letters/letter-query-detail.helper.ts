import type {
  AuthUser,
  CustomFieldValues,
  LetterRef,
  StageColor,
  StageOutcome,
  TaskStage,
  TaskSystemState,
} from '@nodus/contracts';

import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { CounterpartyReader } from '../../crm/ports/counterparty-reader.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { TaskOriginReader } from '../../tasks/ports/task-origin-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { canRegisterLetters } from '../access/letter-access.js';
import type { LetterOutgoingMailService } from '../mail/letter-outgoing-mail.service.js';
import { loadCompanyDefaultSigners } from './letter-default-signers.helper.js';
import type { LetterHoldersRepository } from './letter-holders.repository.js';
import type { LetterDetailRow } from './letter-row.js';
import type { LetterThreadingService } from './letter-threading.service.js';
import type { LettersRepository } from './letters.repository.js';

/** Зависимости для гидратации контекста карточки письма. */
export interface LetterCardContextDeps {
  repo: LettersRepository;
  threading: LetterThreadingService;
  counterparties: CounterpartyReader;
  profiles: UserProfileReader;
  formulas: FormulaCells;
  origins: TaskOriginReader;
  holders: LetterHoldersRepository;
  press: WorkflowPress;
  customFields?: CustomFieldRegistry;
  outgoingMail?: LetterOutgoingMailService;
  visibleIds: (user: AuthUser, letterIds: readonly string[]) => Promise<ReadonlySet<string>>;
  visibleReplies: (
    user: AuthUser,
    letterIds: readonly string[],
  ) => Promise<Map<string, LetterRef[]>>;
}

/**
 * Подгружает вычисляемые поля, подсказки, связи, формулы, держателей, раунд сбора
 * и почтовый контекст для карточки письма `detail` (#56, #463, #464, #632).
 */
export async function loadLetterCardContext(
  user: AuthUser,
  row: LetterDetailRow,
  today: string,
  deps: LetterCardContextDeps,
) {
  const id = row.id;
  const linked = await deps.repo.replyTo(id);
  // Связь «ответ на» конфиденциальное письмо вне участия не раскрывает:
  // номер и тема цели — тот же секрет, что карточка (#461, Р4).
  const replyTo =
    linked && (await deps.visibleIds(user, [linked.id])).has(linked.id) ? linked : null;
  const replies = (await deps.visibleReplies(user, [id])).get(id) ?? [];
  const suggestion =
    linked || row.registeredAt || row.direction === 'outgoing'
      ? null
      : await deps.threading.suggestionBySubject(row.subject, today);
  const [replySuggestion, counterpartySuggestion] = await Promise.all([
    suggestion && (await deps.visibleIds(user, [suggestion.id])).has(suggestion.id)
      ? suggestion
      : null,
    row.counterpartyId || !row.mailFromAddress
      ? Promise.resolve(null)
      : findCounterpartySuggestion(deps.counterparties, row.mailFromAddress),
  ]);
  // Формульные ячейки (#632, Р9/Р6): значения формул типа/вида считаются
  // на чтении и подмешиваются в карту значений ДО сборки DTO.
  const formulas = (
    await deps.formulas.stateFor('letter', [id], undefined, new Map([[id, row.typeId]]), user)
  ).get(id);
  const effectiveRow: LetterDetailRow = formulas
    ? {
        ...row,
        customFields: { ...((row.customFields ?? {}) as CustomFieldValues), ...formulas.values },
      }
    : row;
  // Поручения письма (#463): после первого созданного проекта не сменить.
  const projectLocked = (await deps.origins.countCreatedFrom({ kind: 'letter', id })) > 0;
  // Держатели «требует моего действия» (#463, ADR-0026 п.2).
  const awaiting = (await deps.holders.holdersOf([id])).get(id) ?? [];
  // Раунд сбора «Кнопку жмут несколько» (#463, #464).
  const press = await deps.press.viewForRecord(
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
          deps.outgoingMail ? deps.outgoingMail.canSend() : Promise.resolve(false),
          loadCompanyDefaultSigners(deps.customFields, deps.profiles),
        ])
      : [false, []];

  return {
    effectiveRow,
    formulas,
    press,
    extra: {
      replyTo,
      replies,
      replySuggestion,
      counterpartySuggestion,
      awaiting,
      projectLocked,
      mailSendConfigured,
      defaultSigners,
    },
  };
}

/** Подстановка по адресу отправителя (Р6, В2): ровно один активный контакт — пара контрагент+подписант. */
async function findCounterpartySuggestion(
  counterparties: CounterpartyReader,
  fromAddress: string,
): Promise<{ counterpartyId: string; signerId: string } | null> {
  const found = await counterparties.findContactsByEmail(fromAddress);
  return found.length === 1
    ? { counterpartyId: found[0]!.counterpartyId, signerId: found[0]!.contactId }
    : null;
}

/** Преобразует живые стадии маршрутов писем из каталога в DTO `TaskStage[]` (#1319). */
export async function loadLetterCatalogStages(
  catalog: ProcessCatalogReader | undefined,
  viewerId: string,
): Promise<TaskStage[]> {
  if (!catalog) return [];
  const entries = await catalog.stagesCatalog({
    category: 'letter',
    viewerId,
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

/** Загружает видимые ответы и ссылки «Ответ на» для страницы писем (вынесено из `LettersQueryService`, I5). */
export async function loadVisibleLetterReplies<T extends { id: string }>(
  relations: { registeredRepliesOf(ids: readonly string[]): Promise<Map<string, T[]>> } | undefined,
  letterIds: readonly string[],
  resolveVisible: (ids: readonly string[]) => Promise<ReadonlySet<string>>,
): Promise<Map<string, T[]>> {
  if (!relations || letterIds.length === 0) return new Map();
  const raw = await relations.registeredRepliesOf(letterIds);
  const allIds = [...raw.values()].flat().map((ref) => ref.id);
  if (allIds.length === 0) return new Map();
  const visible = await resolveVisible(allIds);
  return new Map(
    [...raw]
      .map(([parentId, list]) => [parentId, list.filter((ref) => visible.has(ref.id))] as const)
      .filter(([, kept]) => kept.length > 0),
  );
}

/** Загружает видимые бейджи «Ответ на» для страницы писем (I5). */
export async function loadVisibleLetterReplyTos<T extends { id: string }>(
  repo: { replyTos(ids: readonly string[]): Promise<Map<string, T>> },
  letterIds: readonly string[],
  resolveVisible: (ids: readonly string[]) => Promise<ReadonlySet<string>>,
): Promise<Map<string, T>> {
  const refs = await repo.replyTos(letterIds);
  const visible = await resolveVisible([...refs.values()].map((ref) => ref.id));
  return new Map([...refs].filter(([, ref]) => visible.has(ref.id)));
}

/** Собирает страницу `LetterListItem[]` с учётом вложений, просмотров, ответов и чатов (I5). */
export async function hydrateLetterPageItems<TRow extends { id: string }, TItem>(deps: {
  user: AuthUser;
  rows: readonly TRow[];
  registrarStageIds?: ReadonlySet<string>;
  repo: {
    attachmentCounts(ids: readonly string[]): Promise<Map<string, number>>;
    viewedLetterIds(userId: string, ids: readonly string[]): Promise<Set<string>>;
    replyTos(ids: readonly string[]): Promise<Map<string, LetterRef>>;
  };
  relations?: { registeredRepliesOf(ids: readonly string[]): Promise<Map<string, LetterRef[]>> };
  holders: { heldLetterIds?(userId: string, ids: readonly string[]): Promise<ReadonlySet<string>> };
  chatMembership?: {
    unreadLetterIds?(userId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
  };
  visibleIds: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
  collectRequiresMyAction: (
    user: AuthUser,
    rows: readonly TRow[],
    held: ReadonlySet<string>,
    registrarStageIds?: ReadonlySet<string>,
  ) => Set<string>;
  toListItems: (
    rows: readonly TRow[],
    counts: Map<string, number>,
    user: AuthUser,
    replyTos: Map<string, LetterRef>,
    viewed: Set<string>,
    extra: {
      repliesByLetter: Map<string, LetterRef[]>;
      requiresMyAction: Set<string>;
      unreadChat: ReadonlySet<string>;
    },
  ) => Promise<TItem[]>;
}): Promise<TItem[]> {
  const ids = deps.rows.map((row) => row.id);
  const [counts, viewed, replyTos, repliesByLetter, held, unreadChat] = await Promise.all([
    deps.repo.attachmentCounts(ids),
    deps.repo.viewedLetterIds(deps.user.id, ids),
    loadVisibleLetterReplyTos(deps.repo, ids, deps.visibleIds),
    loadVisibleLetterReplies(deps.relations, ids, deps.visibleIds),
    typeof deps.holders.heldLetterIds === 'function'
      ? deps.holders.heldLetterIds(deps.user.id, ids)
      : Promise.resolve(new Set<string>()),
    deps.chatMembership?.unreadLetterIds
      ? deps.chatMembership.unreadLetterIds(deps.user.id, ids)
      : Promise.resolve(new Set<string>()),
  ]);
  const requiresMyAction = deps.collectRequiresMyAction(
    deps.user,
    deps.rows,
    held,
    deps.registrarStageIds,
  );
  return deps.toListItems(deps.rows, counts, deps.user, replyTos, viewed, {
    repliesByLetter,
    requiresMyAction,
    unreadChat,
  });
}
