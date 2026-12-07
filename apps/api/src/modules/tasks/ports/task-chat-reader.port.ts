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
}
