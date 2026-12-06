import type { WorkflowActorRole } from '@nodus/contracts';

import type { LetterParticipantRole } from '../letters/letter-participant-role.js';

/** Поля письма, по которым считаются люди ролей (строка детали письма). */
export interface LetterRoleRow {
  direction: string;
  createdBy: string;
  registrarId: string | null;
  addresseeId: string | null;
  executorId: string | null;
  resolverId: string | null;
}

/** Роль движка → роль строки `letter_participants` (#463). */
const PARTICIPANT_ROLE: Partial<Record<WorkflowActorRole, LetterParticipantRole>> = {
  participant: 'participant',
  observer: 'observer',
  reader: 'reader',
};

/**
 * Люди ролей письма (#463, ADR-0026): обратная сторона `subject().roles` —
 * кто в письме исполнитель, расписавший, получатели. Один словарь для шагов
 * («уведомить расписавшего»), держателей «требует моего действия» и
 * источника сбора отметок (`role: reader`). Порядок — порядок ролей, затем
 * порядок строк участников; без дублей.
 */
export function letterRolePeople(
  letter: LetterRoleRow,
  participants: readonly { userId: string; role: LetterParticipantRole }[],
  roles: readonly WorkflowActorRole[],
): string[] {
  const out = new Set<string>();
  for (const role of roles) {
    const single = singleOf(letter, role);
    if (single) out.add(single);
    const participantRole = PARTICIPANT_ROLE[role];
    if (!participantRole) continue;
    for (const p of participants) if (p.role === participantRole) out.add(p.userId);
  }
  return [...out];
}

/** Роли актора в письме — тот же словарь, что `letterRolePeople`. */
export function letterRolesOf(
  letter: LetterRoleRow,
  participants: readonly { userId: string; role: LetterParticipantRole }[],
  userId: string,
): Set<WorkflowActorRole> {
  const roles = new Set<WorkflowActorRole>();
  for (const role of ['registrar', 'addressee', 'executor', 'resolver', 'author'] as const) {
    if (singleOf(letter, role) === userId) roles.add(role);
  }
  for (const [role, participantRole] of Object.entries(PARTICIPANT_ROLE)) {
    if (participants.some((p) => p.userId === userId && p.role === participantRole)) {
      roles.add(role as WorkflowActorRole);
    }
  }
  return roles;
}

function singleOf(letter: LetterRoleRow, role: WorkflowActorRole): string | null {
  switch (role) {
    case 'registrar':
      return letter.registrarId;
    case 'addressee':
      return letter.addresseeId;
    case 'executor':
      return letter.executorId;
    case 'resolver':
      return letter.resolverId;
    case 'author':
      return letter.direction === 'outgoing' ? letter.createdBy : null;
    default:
      return null;
  }
}

/** Возвращает id активных участников открытого сбора: для `sequential` — первого активного (DATA-18). */
export async function selectActivePressWaiting(
  view: {
    completed: boolean;
    order: 'parallel' | 'sequential';
    entries: readonly { userId: string; order: number; state: string }[];
  } | null,
  filterActive: (ids: string[]) => Promise<string[]>,
): Promise<string[]> {
  if (!view || view.completed) return [];
  const waiting = view.entries
    .filter((entry) => entry.state === 'waiting' || entry.state === 'returned')
    .sort((a, b) => a.order - b.order);
  if (waiting.length === 0) return [];
  const active = new Set(await filterActive(waiting.map((entry) => entry.userId)));
  const activeWaiting = waiting.filter((entry) => active.has(entry.userId));
  return (view.order === 'sequential' ? activeWaiting.slice(0, 1) : activeWaiting).map(
    (entry) => entry.userId,
  );
}
