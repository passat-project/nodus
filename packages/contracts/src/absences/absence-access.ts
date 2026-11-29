import { ABSENCE_TYPES, type AbsenceType } from './absence-types.js';

/**
 * Чьи отсутствия ведёт зритель (#1097) — считается один раз на запрос:
 * сервер собирает область из прав и оргструктуры, моки веба — из прав
 * демо-пользователя. Правила ниже — одна грамматика на сервер, моки и
 * интерфейс; истина при мутации — всегда сервер (I8).
 */
export interface AbsenceViewerScope {
  actorId: string;
  /** Ведёт отсутствия всех (отдел кадров, право `absence.manage`). */
  all: boolean;
  /** Подчинённые по оргструктуре (право `absence.manage_subordinates`). */
  subordinateIds: ReadonlySet<string>;
}

interface AbsenceOwnership {
  userId: string;
  type: AbsenceType;
  createdById: string | null;
}

/** Ведёт ли зритель отсутствия этого человека (кадры или руководитель). */
export function canManageAbsencesOf(scope: AbsenceViewerScope, userId: string): boolean {
  return scope.all || scope.subordinateIds.has(userId);
}

/** Видит ли причину без маски, комментарий и автора: ведущий или сам сотрудник. */
export function canSeeAbsenceDetails(scope: AbsenceViewerScope, userId: string): boolean {
  return canManageAbsencesOf(scope, userId) || scope.actorId === userId;
}

/** Может ли добавить человеку отсутствие с этой причиной: ведущий — любую,
 *  сам сотрудник — себе и только причину для самостоятельного ввода. */
export function canAddAbsence(
  scope: AbsenceViewerScope,
  userId: string,
  type: AbsenceType,
): boolean {
  // Дисциплинарную причину (прогул) ставит только отдел кадров: руководитель
  // ведёт отпуска и больничные, но не отмечает нарушения.
  if (ABSENCE_TYPES[type].restricted && !scope.all) return false;
  if (canManageAbsencesOf(scope, userId)) return true;
  return userId === scope.actorId && ABSENCE_TYPES[type].selfService;
}

/**
 * Может ли править и удалять запись: ведущий — любую запись своих людей;
 * сам сотрудник — только своё отсутствие, которое сам и внёс, и только с
 * причиной, доступной для самостоятельного ввода (запись кадров о его
 * отпуске или прогуле он не меняет).
 */
export function canEditAbsence(scope: AbsenceViewerScope, absence: AbsenceOwnership): boolean {
  // Отметку нарушения не правит и не снимает никто, кроме отдела кадров.
  if (ABSENCE_TYPES[absence.type].restricted && !scope.all) return false;
  if (canManageAbsencesOf(scope, absence.userId)) return true;
  return (
    absence.userId === scope.actorId &&
    absence.createdById === scope.actorId &&
    ABSENCE_TYPES[absence.type].selfService
  );
}
