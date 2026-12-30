import {
  OUTGOING_FIELD_IDS,
  type AuthUser,
  type ListLettersQuery,
  type UpdateLetterBody,
  type UserRef,
} from '@nodus/contracts';

import { buildSmartSearchPrismaAnd } from '../../../core/search/smart-search-sql.js';
import { runPaginatedWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
import {
  canRegisterLetters,
  canViewConfidential,
  canViewLetter,
  letterAccessOf,
} from '../access/letter-access.js';
import type { RegistrationValues } from './letter-fields.validator.js';
import type { LetterDetailRow, LetterListRow } from './letter-row.js';

/**
 * Чистые конструкторы Prisma `where`-условий для списков писем (#55, #461, #464):
 * вынесены из `LettersQueryService`, чтобы сервис оставался компактным (I5).
 */

/** Видимость незарегистрированных исходящих в реестре `box=outgoing` (#464):
 *  зарегистрированные видны всем (с учётом конфиденциальности), черновик —
 *  только автору и участникам, активное незарегистрированное — ещё и канцелярии
 *  (для конфиденциального — только после подписи или с правом view_confidential). */
export function outgoingVisibilityWhere(user: AuthUser) {
  const registrar = canRegisterLetters(user);
  const confAll = canViewConfidential(user);
  return {
    OR: [
      { registeredAt: { not: null } },
      { createdBy: user.id },
      { signedById: user.id },
      { participants: { some: { userId: user.id } } },
      ...(registrar
        ? [
            confAll
              ? { systemState: { not: 'backlog' } }
              : {
                  systemState: { not: 'backlog' },
                  OR: [{ confidential: false }, { signedById: { not: null } }],
                },
          ]
        : confAll
          ? [{ systemState: { not: 'backlog' }, confidential: true }]
          : []),
    ],
  };
}

/** Фильтр реестров: конфиденциальные — только участникам и держателям права
 *  (#461, #463, #464). Канцелярия видит подписанные незарегистрированные
 *  конфиденциальные исходящие (для регистрации). */
export function confidentialityWhere(user: AuthUser) {
  if (canViewConfidential(user)) return {};
  const registrar = canRegisterLetters(user);
  return {
    OR: [
      { confidential: false },
      { registrarId: user.id },
      { addresseeId: user.id },
      { executorId: user.id },
      { resolverId: user.id },
      { createdBy: user.id, direction: 'outgoing' },
      { signedById: user.id },
      { participants: { some: { userId: user.id } } },
      ...(registrar
        ? [
            {
              direction: 'outgoing',
              registeredAt: null,
              systemState: { not: 'backlog' },
              signedById: { not: null },
            },
          ]
        : []),
    ],
  };
}

/** Базовый фильтр по вкладке (`new` / `incoming` / `outgoing` / без `box`). */
export function boxWhere(q: ListLettersQuery) {
  const alive = { deletedAt: null };
  const registered = { registeredAt: { not: null } };
  switch (q.box) {
    case 'new':
      // «Новые» — только незарегистрированные ВХОДЯЩИЕ (#464: черновики
      // исходящих живут во вкладке «Исходящие»; #465: закрытые без регистрации
      // показываются только в пресете `closed_unregistered`).
      return {
        ...alive,
        registeredAt: null,
        direction: 'incoming',
        systemState: q.preset === 'closed_unregistered' ? 'closed' : { not: 'closed' },
      };
    case 'incoming':
      return { ...alive, ...registered, direction: 'incoming' };
    case 'outgoing':
      return { ...alive, direction: 'outgoing' };
    default:
      return { ...alive, ...registered };
  }
}

/** Загружает страницу писем с автосменой раскладки клавиатуры при пустом результате (#1807). */
export async function fetchLetterRowsWithLayout<T, C>(
  search: string | undefined,
  cursor: C | undefined,
  limit: number,
  load: (effectiveSearch: string | undefined, after: C | undefined, take: number) => Promise<T[]>,
): Promise<T[]> {
  const { result } = await runPaginatedWithLayoutFallback(
    search,
    Boolean(cursor),
    (s) => load(s || undefined, cursor, limit),
    (rows) => rows.length === 0,
    async (s) => (await load(s, undefined, 1)).length > 0,
  );
  return result;
}

/** Условие поиска по теме, рег. номеру, их номеру, приложенным письмам и контрагентам (многословность, #1964). */
export function buildSearchWhere(search: string, counterpartyIds: readonly string[]) {
  const tokenConds = buildSmartSearchPrismaAnd(search, (escaped) => ({
    OR: [
      { subject: { contains: escaped, mode: 'insensitive' as const } },
      { regNumber: { contains: escaped, mode: 'insensitive' as const } },
      { theirNumber: { contains: escaped, mode: 'insensitive' as const } },
      {
        attachedRefs: {
          some: { number: { contains: escaped, mode: 'insensitive' as const } },
        },
      },
    ],
  }));
  const textMatch =
    tokenConds.length === 1 ? tokenConds[0]! : tokenConds.length > 1 ? { AND: tokenConds } : null;
  if (textMatch && counterpartyIds.length > 0) {
    return [{ OR: [textMatch, { counterpartyId: { in: [...counterpartyIds] } }] }];
  }
  if (textMatch) return [textMatch];
  if (counterpartyIds.length > 0) return [{ counterpartyId: { in: [...counterpartyIds] } }];
  return [];
}

/** Вычисляет множество id писем страницы, требующих действия пользователя (#465):
 *  держатели из `letter_action_holders` ∪ очередь канцелярии (новые входящие +
 *  исходящие на регистрации/отправке). */
export function collectRequiresMyAction(
  user: AuthUser,
  rows: readonly LetterListRow[],
  held: ReadonlySet<string>,
  registrarStageIds?: ReadonlySet<string>,
): Set<string> {
  const result = new Set<string>(held);
  if (!canRegisterLetters(user)) return result;
  for (const row of rows) {
    if (
      (row.direction === 'incoming' && row.registeredAt === null && row.systemState !== 'closed') ||
      (row.direction === 'outgoing' && Boolean(registrarStageIds?.has(row.stageId)))
    ) {
      result.add(row.id);
    }
  }
  return result;
}

/** Строка письма → значения регистрации для валидатора PATCH (#646). */
export function registrationValuesOf(row: LetterDetailRow): RegistrationValues {
  return {
    counterpartyId: row.counterpartyId ?? '',
    signerId: row.signerId,
    theirNumber: row.theirNumber ?? '',
    theirDate: row.theirDate ? row.theirDate.toISOString().slice(0, 10) : '',
    subject: row.subject ?? '',
    receiptMethodId: row.receiptMethodId ?? '',
    projectId: row.projectId,
    // Сохраняем `null` для незаполненного адресата (а не `""`), чтобы в
    // `LETTER_UPDATED.changes.from` не уходила пустая строка вместо UUID (#2039).
    addresseeId: row.addresseeId,
    responseDeadline: row.responseDeadline ? row.responseDeadline.toISOString().slice(0, 10) : null,
    replyToLetterId: null,
  };
}

/** Проверяет право пользователя на правку реквизитов письма с учётом роли участника. */
export function canEditLetterRow(
  user: AuthUser,
  target: LetterDetailRow,
  members: readonly { userId: string; role: string }[],
): boolean {
  const isParticipant = members.some((p) => p.userId === user.id) || target.addresseeId === user.id;
  const isDiscussionMember = members.some((p) => p.userId === user.id && p.role === 'participant');
  return letterAccessOf(user, target, isParticipant, isDiscussionMember).canEdit;
}

/** Признак, что PATCH содержит входящие поля, недоступные автору черновика без права регистрации. */
export function hasIncomingOnlyFields(body: UpdateLetterBody): boolean {
  return (
    body.theirNumber !== undefined ||
    body.theirDate !== undefined ||
    body.receiptMethodId !== undefined ||
    body.addresseeId !== undefined ||
    body.responseDeadline !== undefined ||
    body.attachedRefs !== undefined
  );
}

/** Извлекает список UUID подписантов компании из определений атрибутов (#464). */
export function extractCompanySignerIds(
  defs: readonly { id: string; companyValue?: unknown }[],
): string[] {
  const raw = defs.find((d) => d.id === OUTGOING_FIELD_IDS.companySigners)?.companyValue;
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
}

/** Упорядочивает гидрированные профили сотрудников по исходному порядку UUID. */
export function orderUsersByIds(ids: readonly string[], refs: readonly UserRef[]): UserRef[] {
  const byId = new Map(refs.map((ref) => [ref.id, ref]));
  return ids.map((id) => byId.get(id)).filter((ref): ref is UserRef => ref !== undefined);
}

/** Отбирает id писем, видимых пользователю с учётом участников и надгробий. */
export function filterVisibleLetterIds(
  user: AuthUser,
  rows: readonly (Parameters<typeof canViewLetter>[1] & { id: string; deletedAt: Date | null })[],
  participants: readonly { letterId: string; userId: string }[],
): ReadonlySet<string> {
  const visible = new Set<string>();
  for (const row of rows) {
    if (row.deletedAt !== null) continue;
    const members = new Set(participants.filter((p) => p.letterId === row.id).map((p) => p.userId));
    if (canViewLetter(user, row, members)) visible.add(row.id);
  }
  return visible;
}

/** Исключает конфиденциальные письма и письма секретных проектов в облачном контуре ИИ (fail-closed). */
export async function filterCloudLetterRows<
  T extends { confidential: boolean; projectId: string | null },
>(rows: readonly T[], allSecretProjectIds?: () => Promise<string[]>): Promise<T[]> {
  const hasProject = rows.some((row) => row.projectId !== null);
  const secretIds = hasProject && allSecretProjectIds ? new Set(await allSecretProjectIds()) : null;
  return rows.filter(
    (row) =>
      !row.confidential &&
      (row.projectId === null || (secretIds !== null && !secretIds.has(row.projectId))),
  );
}

/** Prisma-условие исключения писем секретных проектов (fail-closed при отсутствии порта). */
export async function secretProjectsExclusionWhere(allSecretProjectIds?: () => Promise<string[]>) {
  if (!allSecretProjectIds) return [{ projectId: null }];
  const secretIds = await allSecretProjectIds();
  return secretIds.length === 0
    ? []
    : [{ OR: [{ projectId: null }, { projectId: { notIn: secretIds } }] }];
}

/** Prisma-условие исключения писем скрытых от пользователя закрытых проектов (#2038). */
export async function hiddenProjectsExclusionWhere(
  user: AuthUser,
  viewScopeFor?: (actor: AuthUser) => Promise<{ hiddenProjectIds: string[] }>,
) {
  if (canViewConfidential(user) || !viewScopeFor) return [];
  const scope = await viewScopeFor(user);
  return scope.hiddenProjectIds.length === 0
    ? []
    : [{ OR: [{ projectId: null }, { projectId: { notIn: scope.hiddenProjectIds } }] }];
}

/** Фильтрует строки писем, исключая привязанные к скрытым закрытым проектам пользователя (#2038). */
export async function filterHiddenProjectLetterRows<T extends { projectId: string | null }>(
  user: AuthUser,
  rows: readonly T[],
  viewScopeFor?: (actor: AuthUser) => Promise<{ hiddenProjectIds: string[] }>,
): Promise<T[]> {
  if (canViewConfidential(user) || !viewScopeFor || !rows.some((r) => r.projectId !== null)) {
    return [...rows];
  }
  const { hiddenProjectIds } = await viewScopeFor(user);
  if (hiddenProjectIds.length === 0) return [...rows];
  const hidden = new Set(hiddenProjectIds);
  return rows.filter((row) => !row.projectId || !hidden.has(row.projectId));
}
