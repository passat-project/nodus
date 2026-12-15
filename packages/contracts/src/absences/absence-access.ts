import { ABSENCE_TYPES, type AbsenceStatus, type AbsenceType } from './absence-types.js';

/**
 * Чьи отсутствия ведёт и согласует зритель (#1097, #1485) — считается один раз
 * на запрос: сервер собирает область из прав и оргструктуры, моки веба — из
 * прав демо-пользователя. Правила ниже — единая грамматика на сервер, моки и
 * интерфейс; истина при мутации — всегда сервер (I8).
 */
export interface AbsenceViewerScope {
  actorId: string;
  /** Ведёт отсутствия всех (отдел кадров / администратор, право `absence.manage`). */
  all: boolean;
  /** Подчинённые по оргструктуре (право `absence.manage_subordinates`). */
  subordinateIds: ReadonlySet<string>;
  /** Согласует и подтверждает заявки в пределах области ведения (`absence.approve`). */
  canApprove?: boolean;
}

interface AbsenceOwnership {
  userId: string;
  type: AbsenceType;
  status?: AbsenceStatus;
  createdById: string | null;
}

/** Ведёт ли зритель отсутствия этого человека (кадры или руководитель). */
export function canManageAbsencesOf(scope: AbsenceViewerScope, userId: string): boolean {
  return scope.all || scope.subordinateIds.has(userId);
}

/** Может ли зритель согласовать (`approve`/`reject`) заявку этого сотрудника (#1485):
 *  требуется право `absence.approve` и принадлежность сотрудника к области ведения. */
export function canApproveAbsence(scope: AbsenceViewerScope, userId: string): boolean {
  return scope.canApprove === true && canManageAbsencesOf(scope, userId);
}

/** Может ли зритель сразу оформить отсутствие в статусе `confirmed` (#1485 В2):
 *  - держатель `absence.manage` (Кадровик, Администратор) — любому сотруднику;
 *  - руководитель с `absence.approve` — своим подчинённым (но не себе);
 *  - обычный сотрудник и руководитель без `absence.approve` — только `planned`. */
export function canCreateConfirmedAbsence(scope: AbsenceViewerScope, userId: string): boolean {
  return scope.all || canApproveAbsence(scope, userId);
}

/** Видит ли причину без маски, комментарий, автора и детали решения: ведущий или сам сотрудник. */
export function canSeeAbsenceDetails(scope: AbsenceViewerScope, userId: string): boolean {
  return canManageAbsencesOf(scope, userId) || scope.actorId === userId;
}

/** Может ли добавить человеку отсутствие с этой причиной: ведущий — любую (кроме
 *  закрытой без `absence.manage`), сам сотрудник — себе и только selfService. */
export function canAddAbsence(
  scope: AbsenceViewerScope,
  userId: string,
  type: AbsenceType,
): boolean {
  // Дисциплинарную причину (прогул) ставит только держатель `absence.manage`.
  if (ABSENCE_TYPES[type].restricted && !scope.all) return false;
  if (canManageAbsencesOf(scope, userId)) return true;
  return userId === scope.actorId && ABSENCE_TYPES[type].selfService;
}

/**
 * Может ли править и удалять запись (#1097, #1485):
 * - `rejected` — неизменяемый факт отказа (никому нельзя редактировать/удалять);
 * - закрытая причина (`absenteeism`) — только `absence.manage`;
 * - `confirmed` — только `absence.manage` или согласующий в своей области (`canApproveAbsence`);
 *   сотрудник (и руководитель без `absence.approve`) оформленную запись не меняет;
 * - `planned` — ведущий (`canManageAbsencesOf`) либо сам сотрудник (свою selfService-запись).
 */
export function canEditAbsence(scope: AbsenceViewerScope, absence: AbsenceOwnership): boolean {
  const status = absence.status ?? 'confirmed';
  if (status === 'rejected') return false;
  // Отметку нарушения не правит и не снимает никто, кроме держателя `absence.manage`.
  if (ABSENCE_TYPES[absence.type].restricted) return scope.all;
  if (status === 'confirmed') {
    return scope.all || canApproveAbsence(scope, absence.userId);
  }
  if (canManageAbsencesOf(scope, absence.userId)) return true;
  return (
    absence.userId === scope.actorId &&
    absence.createdById === scope.actorId &&
    ABSENCE_TYPES[absence.type].selfService
  );
}
