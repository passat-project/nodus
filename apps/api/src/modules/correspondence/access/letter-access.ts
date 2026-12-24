import type { LetterAccess } from '@nodus/contracts';
import { Permission } from '@nodus/contracts';

/**
 * Видимость писем (#55, Р7; #461, Р4) — одна чистая функция для карточки,
 * списков, дерева связей, моста чата и контрибьютора файлов. Невидимое
 * письмо отвечает 404 без оракула.
 *
 * Правило: зарегистрированное видят все вошедшие; незарегистрированное —
 * только держатели `correspondence.register` («Новые» — рабочее место
 * канцелярии). Незарегистрированное письмо не имеет номера, поэтому его
 * утечка — утечка входящего документа до учёта. Конфиденциальное (#461)
 * сужает круг до участников (регистратор, адресат, исполнитель письма,
 * расписавший, участники обсуждения) и держателей
 * `correspondence.view_confidential` — ни администратор, ни замещение
 * канцелярии не видят его без отдельной выдачи права.
 */

/** Держатель права регистрации (канцелярия/администратор). */
export function canRegisterLetters(user: { permissions: readonly string[] }): boolean {
  return user.permissions.includes(Permission.CORRESPONDENCE_REGISTER);
}

/** Держатель права «видеть конфиденциальные вне участников» (#461, В3). */
export function canViewConfidential(user: { permissions: readonly string[] }): boolean {
  return user.permissions.includes(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL);
}

/** Строка письма в объёме видимости. */
export interface LetterVisibilityRow {
  /** Направление письма (`incoming` | `outgoing`, #464); если не задано — входящее. */
  direction?: string;
  /** Системное состояние стадии (`backlog` | `active` | `closed`, #464). */
  systemState?: string;
  /** Автор письма (`createdBy`, #464): автор исходящего видит свой черновик и конфиденциальное. */
  createdBy?: string;
  registeredAt: Date | null;
  confidential: boolean;
  registrarId: string | null;
  addresseeId: string | null;
  /** Исполнитель письма (#463): круг резолюции — тоже круг видимости. */
  executorId: string | null;
  /** Расписавший (#463): наложивший резолюцию видит письмо всегда. */
  resolverId: string | null;
  /** Сотрудник, подписавший исходящее (#464). */
  signedById?: string | null;
}

const NOBODY: ReadonlySet<string> = new Set();

/** Видно ли письмо этому сотруднику; `participants` — состав участников
 *  (для конфиденциальных и незарегистрированных исходящих читается до проверки). */
export function canViewLetter(
  user: { id: string; permissions: readonly string[] },
  row: LetterVisibilityRow,
  participants: ReadonlySet<string> = NOBODY,
): boolean {
  if (row.registeredAt === null) {
    // Незарегистрированное исходящее (#464):
    // - в «Черновике» (`backlog`) — только автор и приглашённые участники;
    // - после выхода из черновика (согласование/подпись/регистрация) — также
    //   подписавший и канцелярия (чтобы принять на регистрацию).
    // Новое входящее — только канцелярия.
    if (row.direction === 'outgoing') {
      const inDraft = row.systemState === 'backlog';
      const isMember =
        row.createdBy === user.id || row.signedById === user.id || participants.has(user.id);
      if (isMember) return true;
      if (inDraft) return false;
      // Конфиденциальное исходящее до регистрации: канцелярия получает доступ
      // только после подписи (стадия «На регистрации»), либо при праве view_confidential.
      if (row.confidential) {
        return canViewConfidential(user) || (canRegisterLetters(user) && Boolean(row.signedById));
      }
      return canRegisterLetters(user);
    }
    return canRegisterLetters(user);
  }
  if (!row.confidential) return true;
  if (canViewConfidential(user)) return true;
  return (
    row.registrarId === user.id ||
    row.addresseeId === user.id ||
    row.executorId === user.id ||
    row.resolverId === user.id ||
    (row.direction === 'outgoing' && row.createdBy === user.id) ||
    row.signedById === user.id ||
    participants.has(user.id)
  );
}

/**
 * Имеет ли сотрудник с правом `correspondence.register` полномочия регистратора
 * именно на ЭТО конфиденциальное письмо: регистратор этого письма, держатель
 * `correspondence.view_confidential`, либо канцелярия до регистрации на входящем
 * или подписанном исходящем.
 */
export function hasConfidentialRegistrarAccess(
  user: { id: string; permissions: readonly string[] },
  row: {
    direction?: string;
    registeredAt: Date | null;
    registrarId?: string | null;
    signedById?: string | null;
    confidential: boolean;
  },
): boolean {
  if (!row.confidential) return true;
  if (canViewConfidential(user) || row.registrarId === user.id) return true;
  const unregistered = row.registeredAt === null;
  return (
    (unregistered && row.direction !== 'outgoing') ||
    (unregistered && row.direction === 'outgoing' && Boolean(row.signedById))
  );
}

/**
 * Права карточки (сервер — истина, I8):
 * - входящее: правка реквизитов и удаление спама — канцелярия;
 * - исходящее (#464): в «Черновике» (`backlog`) реквизиты и файлы правят автор
 *   и участники обсуждения (`role = 'participant'`); после выхода из черновика
 *   файлы заморожены для всех; после регистрации бумажной подписи канцелярия
 *   прикладывает скан (`canUploadSignedScan`);
 * - «Ответить» (`canReply`): любой, кто видит зарегистрированное входящее.
 */
export function letterAccessOf(
  user: { id: string; permissions: readonly string[] },
  row: {
    direction?: string;
    createdBy?: string;
    registeredAt: Date | null;
    systemState: string;
    addresseeId: string | null;
    registrarId: string | null;
    signedById?: string | null;
    confidential: boolean;
    signMethod?: string | null;
  },
  isParticipant: boolean,
  isDiscussionMember: boolean = isParticipant,
  projectHidden = false,
): LetterAccess {
  const registrar = canRegisterLetters(user);
  const registered = row.registeredAt !== null;
  const isOutgoing = row.direction === 'outgoing';
  const isAuthor = isOutgoing && row.createdBy === user.id;
  // Черновик исходящего — только незарегистрированное исходящее в состоянии backlog.
  const isDraftOutgoing = isOutgoing && !registered && row.systemState === 'backlog';
  // Адресат входящего и автор исходящего — участники беседы по построению.
  const participant = isParticipant || row.addresseeId === user.id || isAuthor;
  const confidentialJoin =
    !row.confidential || row.registrarId === user.id || isAuthor || canViewConfidential(user);
  const registrarOfLetter = registrar && hasConfidentialRegistrarAccess(user, row);
  return {
    canEdit: isDraftOutgoing ? isAuthor || isDiscussionMember : registrarOfLetter,
    canDeleteSpam: !isOutgoing && !registered && row.systemState !== 'closed' && registrar,
    canJoin:
      !participant &&
      !isDraftOutgoing &&
      !projectHidden &&
      (registered || registrar) &&
      confidentialJoin,
    isParticipant: participant,
    canEditFiles: isDraftOutgoing && (isAuthor || isDiscussionMember),
    canUploadSignedScan:
      isOutgoing &&
      registered &&
      row.systemState !== 'closed' &&
      row.signMethod === 'paper' &&
      registrarOfLetter,
    canReply: !isOutgoing && registered,
    canInvite: isDraftOutgoing
      ? isAuthor
      : registrarOfLetter || (row.confidential && isAuthor && registrar),
  };
}

/** Связи правит канцелярия (с полномочиями на это конфиденциальное письмо); у исходящего в черновике — также автор (#464). */
export function canManageRelations(
  user: { id?: string; permissions: readonly string[] },
  row?: {
    direction?: string;
    systemState?: string;
    createdBy?: string;
    registeredAt?: Date | null;
    registrarId?: string | null;
    signedById?: string | null;
    confidential?: boolean;
  },
): boolean {
  if (
    canRegisterLetters(user) &&
    (!row ||
      hasConfidentialRegistrarAccess(
        { id: user.id ?? '', permissions: user.permissions },
        {
          direction: row.direction,
          registeredAt: row.registeredAt ?? null,
          registrarId: row.registrarId ?? null,
          signedById: row.signedById ?? null,
          confidential: Boolean(row.confidential),
        },
      ))
  ) {
    return true;
  }
  if (
    row &&
    row.direction === 'outgoing' &&
    row.systemState === 'backlog' &&
    (row.registeredAt === undefined || row.registeredAt === null) &&
    user.id !== undefined &&
    row.createdBy === user.id
  ) {
    return true;
  }
  return false;
}

/**
 * Право пригласить сотрудника в письмо (`POST /letters/:id/participants`, #440):
 * - в черновике исходящего (`outgoing && backlog && registeredAt === null`):
 *   только автор черновика;
 * - роль `'participant'` вне черновика: канцелярия при наличии видимости
 *   конфиденциального письма (регистратор письма, `view_confidential` или
 *   незарегистрированное входящее/подписанное исходящее);
 * - роль `'observer'` (наблюдатель из @упоминания в чате письма):
 *   - незарегистрированное письмо — канцелярия с доступом к письму или автор исходящего;
 *   - зарегистрированное конфиденциальное — адресат, расписавший, исполнитель
 *     письма, автор исходящего или держатель `correspondence.view_confidential`;
 *   - зарегистрированное обычное — адресат, расписавший, исполнитель письма,
 *     автор исходящего или канцелярия (`correspondence.register`).
 */
export function canInviteLetterParticipants(
  user: { id: string; permissions: readonly string[] },
  row: {
    direction?: string;
    systemState?: string;
    createdBy?: string;
    registeredAt: Date | null;
    confidential: boolean;
    registrarId?: string | null;
    signedById?: string | null;
    addresseeId: string | null;
    executorId: string | null;
    resolverId: string | null;
  },
  role: 'participant' | 'observer' = 'participant',
): boolean {
  const isDraftOutgoing =
    row.direction === 'outgoing' && row.registeredAt === null && row.systemState === 'backlog';
  const isDraftAuthor = isDraftOutgoing && row.createdBy === user.id;
  if (isDraftOutgoing) {
    return isDraftAuthor;
  }
  // Для конфиденциального письма канцелярия без права view_confidential и вне
  // статуса регистратора письма не может добавлять полных участников.
  const registrarHasConfidentialAccess =
    !row.confidential ||
    canViewConfidential(user) ||
    row.registrarId === user.id ||
    (row.registeredAt === null && row.direction !== 'outgoing') ||
    (row.registeredAt === null && row.direction === 'outgoing' && Boolean(row.signedById));
  if (role === 'participant') {
    return canRegisterLetters(user) && registrarHasConfidentialAccess;
  }
  // Роль наблюдателя (`observer`): до регистрации правила строгие (как у карточки).
  if (row.registeredAt === null) {
    return canRegisterLetters(user) && registrarHasConfidentialAccess;
  }
  const isResponsible =
    row.addresseeId === user.id ||
    row.resolverId === user.id ||
    row.executorId === user.id ||
    (row.direction === 'outgoing' && row.createdBy === user.id);
  if (row.confidential) {
    return isResponsible || canViewConfidential(user);
  }
  return isResponsible || canRegisterLetters(user);
}
