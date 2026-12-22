/** Ростер проекта с опциональным флагом активности руководителя. */
export interface ProjectRosterLike {
  managerId: string;
  managerActive?: boolean;
  memberIds: readonly string[];
}

/** Ростер письма с опциональным флагом активности владельца. */
export interface LetterRosterLike {
  ownerId: string;
  ownerActive?: boolean;
  members: readonly { userId: string }[];
}

/**
 * Возвращает список уникальных ID активных участников проекта, исключая
 * руководителя, если его учётная запись деактивирована (`managerActive === false`).
 */
export function activeProjectRosterIds(roster: ProjectRosterLike): string[] {
  const managerPart = roster.managerActive === false ? [] : [roster.managerId];
  return [...new Set([...managerPart, ...roster.memberIds])];
}

/** Проверяет, состоит ли пользователь среди активных участников проекта. */
export function isActiveProjectRosterMember(
  roster: ProjectRosterLike | null | undefined,
  userId: string,
): boolean {
  if (!roster) return false;
  if (roster.managerActive !== false && roster.managerId === userId) return true;
  return roster.memberIds.includes(userId);
}

/**
 * Возвращает список уникальных ID активных участников письма, исключая
 * владельца, если его учётная запись деактивирована (`ownerActive === false`).
 */
export function activeLetterRosterIds(roster: LetterRosterLike): string[] {
  const ownerPart = roster.ownerActive === false ? [] : [roster.ownerId];
  return [...new Set([...ownerPart, ...roster.members.map((m) => m.userId)])];
}

/** Проверяет, состоит ли пользователь среди активных участников письма. */
export function isActiveLetterRosterMember(
  roster: LetterRosterLike | null | undefined,
  userId: string,
): boolean {
  if (!roster) return false;
  if (roster.ownerActive !== false && roster.ownerId === userId) return true;
  return roster.members.some((m) => m.userId === userId);
}
