import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Read-порт чатов папок проекта (`project_node`, #456, ADR-0012):
 * используется модулем `projects` при удалении папки структуры, чтобы
 * запретить удаление папки с живыми сообщениями (409 `PROJECT_NODE_NOT_EMPTY`)
 * без прямого чтения таблиц чата (I3/I6) и без цикла DI.
 */
export const CHAT_NODE_READER = Symbol('CHAT_NODE_READER');

export interface ChatNodeReader {
  /**
   * Проверяет, есть ли в беседе папки `project_node` хотя бы одно живое
   * (не удалённое и не уничтоженное) сообщение. При выключенном флаге `chat`
   * возвращает `false` (I10).
   */
  hasLiveMessages(nodeId: string, tx?: TransactionClient): Promise<boolean>;
}
