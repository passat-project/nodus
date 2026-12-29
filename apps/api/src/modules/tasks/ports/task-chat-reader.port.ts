import type { TaskRef } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Read-порт задач для чата (ADR-0012, #252): беседа задачи — обычная беседа
 * мессенджера `type='task'`, её состав = участники задачи. Модуль chat
 * читает состав, ссылки и видимость через этот порт, не трогая таблицы
 * задач (I3/I6). Владелец данных — tasks (провайдер рядом), экспорт —
 * TasksPortsModule; доменные сервисы задач не экспортируются.
 */
export const TASK_CHAT_READER = Symbol('TASK_CHAT_READER');

export interface TaskChatMember {
  userId: string;
  /** Наблюдатель — без звука (Битрикс24); остальные — со звуком. */
  muted: boolean;
}

export interface TaskChatRoster {
  creatorId: string;
  members: TaskChatMember[];
}

/** Метаданные задачи для карточки общей «Ленты» проекта (#456). */
export interface TaskFeedMeta {
  id: string;
  number: number;
  title: string;
  statusName: string | null;
  closed: boolean;
  confidential: boolean;
}

export interface TaskChatReader {
  /** Состав чата задачи (постановщик, ответственный, соисполнители,
   *  наблюдатели); null — задачи нет или она удалена. */
  roster(taskId: string): Promise<TaskChatRoster | null>;

  /** Ссылки на задачи (номер + название) для строк списка бесед. */
  refs(taskIds: string[]): Promise<TaskRef[]>;

  /** id живых задач, чьё название/номер содержат запрос (#956): серверный
   *  поиск бесед задач по названию сущности (чат фильтрует СВОИ task_id). */
  searchIds(query: string, limit: number): Promise<string[]>;

  /** Видна ли задача пользователю (та же функция видимости модуля задач). */
  canView(taskId: string, user: { id: string; permissions: readonly string[] }): Promise<boolean>;

  /** Батчевая проверка видимости пачки задач с точечной 0-мс проверкой секретных проектов (#1714). */
  canViewMany?(
    taskIds: readonly string[],
    user: { id: string; permissions: readonly string[] },
  ): Promise<Set<string>>;

  /** Решающий ли пользователь текущего шага (#433): только ему чат задачи
   *  открывается read-only, остальным невидимым — нет. */
  isDecider(taskId: string, userId: string): Promise<boolean>;

  /** Задачи, где пользователь — решающий и которые при этом ему ВИДИМЫ
   *  (#952): сырой `TaskDeciders.taskIdsFor` намеренно без гейтов, а поиску
   *  нужен безопасный набор для читаемых бесед. Конфиденциальные вне
   *  участия и скрытые секретные проекты отсекаются `visibleTasksWhere`. */
  deciderTaskIds(userId: string): Promise<string[]>;

  /** Вправе ли пользователь добавлять наблюдателей в задачу (плашка приглашения
   *  после @упоминания не-участника в чате задачи, #440). */
  canInviteObservers(
    taskId: string,
    user: { id: string; permissions: readonly string[] },
  ): Promise<boolean>;

  /** Идентификаторы конфиденциальных, удалённых или отсутствующих задач из пачки (ADR-0050, #1251, #1264):
   *  сообщения и вложения их бесед не попадают в OCR-выдержки и `search_chunks`. */
  confidentialTaskIds?(taskIds: readonly string[], tx?: TransactionClient): Promise<Set<string>>;

  /** Идентификаторы мягко удалённых или отсутствующих задач из пачки (#1264):
   *  сообщения их бесед отдаются в поисковый индекс как tombstone (`deleted: true`). */
  deletedTaskIds?(taskIds: readonly string[]): Promise<Set<string>>;

  /** `projectId` и признак завершения/удаления задачи для синхронизации `conversations` и проверки пересылки (#456, #2006). */
  projectIdAndClosed?(
    taskId: string,
    tx?: TransactionClient,
  ): Promise<{ projectId: string | null; closed: boolean; deleted: boolean } | null>;

  /** Батч-чтение приватности и проекта задач под `ORDER BY id ASC FOR SHARE` внутри `tx` (защита от TOCTOU при пересылке, #2006). */
  forwardPrivacyStates?(
    taskIds: readonly string[],
    tx: TransactionClient,
  ): Promise<Map<string, { projectId: string | null; confidential: boolean; deleted: boolean }>>;

  /** Видимые актору живые задачи в проекте (для общей «Ленты» и витрины проекта, I8, #456, #1510).
   *  Опциональный `onlyIds` сужает проверку до конкретных кандидатов (например, бесед с вложениями). */
  visibleTaskIdsInProject?(
    actor: { id: string; permissions: readonly string[] },
    projectId: string,
    onlyIds?: readonly string[],
  ): Promise<string[]>;

  /** Батч метаданных задач для карточек «Ленты» проекта (#456). */
  taskFeedMeta?(taskIds: readonly string[]): Promise<TaskFeedMeta[]>;

  /**
   * Возвращает `true`, только если задача жива, не конфиденциальна и её тип не
   * ограничен (`restricted`): безопасно ли рассылать `chat.project_activity` и
   * открывать ветку не-участникам в «Ленте»/«Витрине» проекта (#456, #1711).
   */
  isPublicToProject?(taskId: string): Promise<boolean>;

  /**
   * Батчево возвращает id задач из пачки, недоступных не-участникам проекта
   * (конфиденциальные, удалённые/отсутствующие, задачи секретных проектов и
   * задачи ограниченных типов `restricted`, fail-closed, #1711).
   */
  nonPublicTaskIds?(taskIds: readonly string[]): Promise<Set<string>>;

  /** Проверяет, может ли не-участник вступить наблюдателем в открытую неконфиденциальную
   *  задачу (#1961): требует постоянной видимости (вне временных веток `decider`/`press`),
   *  допуска к `restricted`-типу, отсутствия замка `observers` и read-only стадии. */
  canJoinQuietly?(
    taskId: string,
    actor: { id: string; permissions: readonly string[] },
    expectedProjectId?: string,
  ): Promise<boolean>;

  /** Добавляет участника проекта наблюдателем открытой неконфиденциальной задачи (`POST /join`, #456). */
  joinAsObserver?(
    taskId: string,
    actor: { id: string; permissions: readonly string[] },
    expectedProjectId?: string,
  ): Promise<'joined' | 'already_member' | 'forbidden'>;

  /** Идентификаторы файлов, активно привязанных к живым задачам (`detached_at IS NULL`, #495):
   *  исключает оживление подписанных URL в чате задачи после восстановления откреплённого файла из корзины. */
  liveAttachmentFileIds?(fileIds: readonly string[], tx?: TransactionClient): Promise<Set<string>>;
}
