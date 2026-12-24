/**
 * Read-порт задач для модуля проектов (ADR-0012, #52 Р11): проекция
 * участия «из задач» (Р2) пересчитывается по событиям task.*, а истину о
 * составе живых задач знает только владелец данных. Модуль projects читает
 * состав через этот порт, не трогая таблицы задач (I3/I6). Провайдер —
 * рядом, экспорт — TasksPortsModule.
 */
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

export const TASK_PROJECT_READER = Symbol('TASK_PROJECT_READER');

/** Роль в задаче, дающая доступ к работе после перевода проекта в секретный. */
export type ProjectTaskHolderRole = 'creator' | 'assignee' | 'coexecutor';

export interface ProjectTaskHolder {
  userId: string;
  roles: ProjectTaskHolderRole[];
  taskCount: number;
}

/** Снимок ролей задач проекта для перевода в секретный (#541): кто станет
 *  участником, кого ждёт действие и кто потеряет доступ наблюдателем. */
export interface ProjectTaskStaffing {
  holders: ProjectTaskHolder[];
  /** Решающие с ожидающим действием (action-кнопки текущего статуса). */
  deciderIds: string[];
  /** Наблюдатели задач: в состав не переносятся, доступ теряют. */
  observers: { userId: string; taskCount: number }[];
}

/** Агрегаты ПРЯМЫХ задач одного узла (#467): GROUP BY на стороне владельца. */
export interface TaskNodeRollup {
  nodeId: string;
  taskCount: number;
  doneCount: number;
  plannedMinutes: number;
  spentMinutes: number;
  /** ISO-строки; null — значений нет. */
  nearestDeadline: string | null;
  latestDeadline: string | null;
}

export interface TaskProjectReader {
  /** Действующие участники задач проекта БЕЗ наблюдателей (Р2, вердикт
   *  29.10): постановщик, ответственный, соисполнители живых задач;
   *  уникальные id. Пустой массив — задач нет. */
  membersOf(projectId: string, tx?: TransactionClient): Promise<string[]>;

  /** ВСЕ носители ролей задач проекта (включая наблюдателей) — гейт снятия
   *  из секретного проекта: иначе снятый продолжает получать push/уведомления
   *  по задачам (security #52). */
  roleHolderIds(projectId: string): Promise<string[]>;

  /** Снимок ролей задач проекта для перевода в секретный (#541): носители
   *  ролей с числом задач, решающие с ожидающим действием, наблюдатели.
   *  `viewer` — фильтр видимости для превью (#461, #437): чужие конфиденциальные
   *  задачи и задачи ограниченных типов руководитель не видит даже в сводках;
   *  при конвертации (без viewer) снимок полный — работа не отбирается.
   *  `tx` — чтение в транзакции смены видимости после лока строки проекта. */
  staffingOf(
    projectId: string,
    opts?: { viewer?: { id: string; permissions: readonly string[] }; tx?: TransactionClient },
  ): Promise<ProjectTaskStaffing>;

  /** open→secret: наблюдатели задач, не вошедшие в новый состав, теряют
   *  доступ — их роль снимается в транзакции смены видимости, иначе события
   *  task.* (audience) продолжают уходить им с заголовком задачи (#541). */
  detachObservers(
    tx: TransactionClient,
    projectId: string,
    userIds: readonly string[],
  ): Promise<void>;

  /** Задачи проекта, где сотрудник держит роль (включая наблюдателя) — для
   *  списка в ошибке снятия из состава (решение владельца п.5, #541). При
   *  переданном `actor` (#437) заголовки невидимых актору задач маскируются. */
  roleTasksOf(
    projectId: string,
    userId: string,
    actor?: { id: string; permissions: readonly string[] },
  ): Promise<{ id: string; number: number; title: string }[]>;

  /** Батч-подсчёт числа активных (незакрытых) видимых актёру задач проекта по списку
   *  пользователей — для предупреждения при снятии из закрытого проекта (#1794). */
  activeTaskCountsByUsers?(
    projectId: string,
    userIds: readonly string[],
    actor?: { id: string; permissions: readonly string[] },
  ): Promise<Record<string, number>>;

  /** Карта `userId -> Set<taskId>` активных (незакрытых) задач проекта,
   *  где пользователь — прямой участник (`creator`, `assignee`, `task_participants`),
   *  чтобы при снятии с закрытого проекта не стирать уведомления по ним (#1794). */
  activeParticipantTaskIds?(
    projectId: string,
    userIds: readonly string[],
  ): Promise<Map<string, Set<string>>>;

  /** Батч-карта `projectId -> userId -> Set<taskId>` активных задач по массиву закрытых проектов (#1794). */
  activeParticipantTaskIdsByProjects?(
    projectIds: readonly string[],
    userIds: readonly string[],
  ): Promise<Map<string, Map<string, Set<string>>>>;

  /** Внешние сотрудники (не входящие в `projectMemberIds`), участвующие в активных
   *  видимых актёру задачах закрытого проекта — для секции «Только в задачах» (#1794). */
  externalActiveTaskHolders?(
    projectId: string,
    projectMemberIds: readonly string[],
    actor: { id: string; permissions: readonly string[] },
  ): Promise<{ userId: string; tasks: { id: string; number: number; title: string }[] }[]>;

  /** projectId живой задачи; null — задачи нет (или удалена). */
  projectIdOf(taskId: string): Promise<string | null>;

  /** projectId живой НЕконфиденциальной задачи НЕограниченного типа: для
   *  публикации шага «Написать в чат» в общий канал проекта (SEC-11). */
  publicProjectIdOf?(taskId: string): Promise<string | null>;

  /** Агрегаты прямых задач узлов проекта (#467). При переданном `actor` (#437)
   *  считаются только видимые пользователю задачи (приватные типы не утекают);
   *  без `actor` (системная проверка удаления узла) — все живые задачи. */
  nodeRollups(
    projectId: string,
    actor?: { id: string; permissions: readonly string[] },
    tx?: TransactionClient,
  ): Promise<TaskNodeRollup[]>;

  /** Есть ли в узлах проекта хотя бы одна живая задача (structureSummary
   *  карточки: сводка дерева, #467). */
  hasNodeTasks(projectId: string): Promise<boolean>;

  /** Живые задачи набора узлов (#632, move-preview): формулы папок и
   *  поддерева пересчитываются/сравниваются по ним. `actor` — фильтр единой
   *  видимости (конфиденциальные задачи и ограниченные типы чужих не попадают
   *  в диалог превью, Р7/#437). */
  taskIdsInNodes(
    projectId: string,
    nodeIds: readonly string[],
    actor?: { id: string; permissions: readonly string[] },
  ): Promise<string[]>;

  /** Идентификаторы всех живых задач проекта (для каскадной очистки уведомлений при смене видимости). */
  taskIdsOfProject?(projectId: string): Promise<string[]>;

  /** Карта `taskId -> projectId` для батча задач (включая удалённые), чтобы при отзыве прав очищать уведомления по задачам. */
  projectIdsOf?(taskIds: readonly string[]): Promise<Map<string, string>>;
}
