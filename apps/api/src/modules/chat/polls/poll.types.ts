/** Черновик опроса, собранный до вставки сообщения (ID — из JS, чтобы
 *  payload-снапшот и строки БД совпадали). */
export interface PollDraft {
  pollId: string;
  question: string;
  options: Array<{ id: string; text: string }>;
  multiple: boolean;
  anonymous: boolean;
  revote: boolean;
  /** Разрешено ли участникам добавлять свои варианты (#1359). */
  allowAddOptions: boolean;
  closesAt: Date | null;
}

/** Строка опроса для DTO/экспорта. */
export interface PollRow {
  id: string;
  messageId: string;
  question: string;
  multiple: boolean;
  anonymous: boolean;
  revote: boolean;
  /** Разрешено ли участникам добавлять свои варианты (#1359). */
  allowAddOptions: boolean;
  closesAt: Date | null;
  closedAt: Date | null;
  createdBy: string;
  authorId: string;
  conversationType: string;
  conversationTitle: string | null;
  conversationId: string;
  createdAt: Date;
  /** Надгробие сообщения: проверяется под блокировкой (TOCTOU, #1121). */
  deletedAt?: Date | null;
}

export interface PollOptionRow {
  id: string;
  pollId: string;
  text: string;
  sortOrder: number;
  createdById: string | null;
}

export interface PollVoteRow {
  pollId: string;
  optionId: string;
  userId: string;
  createdAt: Date;
}

/** Полный снимок опроса для сборки PollView. */
export interface PollSnapshot {
  row: PollRow;
  options: PollOptionRow[];
  votes: PollVoteRow[];
}
