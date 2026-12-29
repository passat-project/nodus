/**
 * Read-порт членства бесед (ADR-0012): модуль notifications читает состав и
 * mute-флаги бесед для ярусного резолвера, не трогая таблицы чата (I3/I6).
 * Владелец данных — chat: реализация `membership-reader.provider.ts` здесь,
 * токен экспортируется через ChatPortsModule; доменные сервисы чата не
 * экспортируются никогда.
 */

export interface ChatMemberState {
  userId: string;
  /** Постоянное выключение уведомлений беседы (ADR-0016 §3). */
  muted: boolean;
  /** Временное выключение уведомлений до указанного момента ISO UTC (null — нет таймера, #2021). */
  mutedUntil?: string | null;
  /** Режим тишины: `all` (обычный / выключены) или `sound_only` (попапы без звука, #2021). */
  muteMode?: 'all' | 'sound_only';
  /** Беседа отложена («Посмотреть позже», #1624): не-срочный Web Push пропускается. */
  snoozed?: boolean;
  /** Подписка на уведомления и счётчики папки (`project_node`, #456); по умолчанию true. */
  following?: boolean;
  /** Курсор беседы (бейдж непрочитанного, #771): уведомление о сообщении
   *  с `seq <= lastReadSeq` не создаётся — прочтено на любом устройстве.
   *  Нет поля (старые реализации порта/фикстуры) — считаем непрочитанным. */
  lastReadSeq?: number;
  /** Момент последнего продвижения курсора; правка после прочтения не
   *  уведомляет (`lastReadAt >= editedAt`). */
  lastReadAt?: string | null;
  /** Курсор чтения основной ленты (`conversation_members.last_feed_read_seq`, #971/#1624):
   *  изолирует прочтение ленты от чтения тредов. */
  lastFeedReadSeq?: number;
  /** Момент последнего прочтения основной ленты (`conversation_members.last_feed_read_at`). */
  lastFeedReadAt?: string | null;
}

/** Курсор чтения конкретного треда (`thread_reads`, #971/#1624). */
export interface ChatThreadReadCursor {
  lastReadSeq: number;
  lastReadAt: string | null;
}

export interface ChatConversationState {
  type:
    'direct' | 'group' | 'project_channel' | 'project_chat' | 'project_node' | 'task' | 'letter';
  title: string | null;
  members: ChatMemberState[];
}

/** Подпись беседы для выдачи поиска (#952): без имён участников. */
export interface ChatConversationRef {
  id: string;
  type: ChatConversationState['type'];
  title: string | null;
  taskId: string | null;
  letterId: string | null;
  /** Личная беседа «Избранное» (`direct` с `userMin === userMax`, #1964). */
  isSelfNotes?: boolean;
}

export const CHAT_MEMBERSHIP_READER = Symbol('CHAT_MEMBERSHIP_READER');

/** Опции фильтрации читаемых бесед для поиска (#1709): скрытые проекты и активные модули (I10). */
export interface ReadableConversationsOptions {
  /** Секретные проекты, скрытые от пользователя (исключают беседы этих проектов из выдачи). */
  hiddenProjectIds?: readonly string[];
  /** Включённые доменные модули (I10): беседы отключённых модулей не возвращаются в поиске. */
  enabledDomains?: {
    tasks?: boolean;
    correspondence?: boolean;
    projects?: boolean;
  };
}

export interface ChatMembershipReader {
  /** Состав беседы с mute-флагами; null — беседы нет. */
  conversationState(conversationId: string): Promise<ChatConversationState | null>;

  /** Точечное состояние одного активного (не скрывшего беседу) участника по PK
   *  `(conversation_id, user_id)` для фоновой перепроверки `WebPushWorker` (#1624).
   *  При переданном `threadRootId` подставляет курсор этого треда из `thread_reads`. */
  memberState?(
    conversationId: string,
    userId: string,
    threadRootId?: string | null,
  ): Promise<ChatMemberState | null>;

  /** Наблюдатели треда (автор корня/реплаи/подписчики/@упоминатые). */
  threadWatcherIds(threadRootId: string): Promise<string[]>;

  /** Курсоры чтения ответов конкретного треда (`thread_reads`) по `userId` (#1624). */
  threadReadCursors?(threadRootId: string): Promise<ReadonlyMap<string, ChatThreadReadCursor>>;

  /** Беседы, сообщения которых пользователь вправе читать (#952, #1709):
   *  членство БЕЗ фильтра hidden («скрытая» — только из списка, доступ есть)
   *  ∪ чаты задач, где он решающий (гейтованный `TASK_CHAT_READER.deciderTaskIds`),
   *  с исключением скрытых секретных проектов и отключённых доменных модулей (I10). */
  readableConversationIds(userId: string, opts?: ReadableConversationsOptions): Promise<string[]>;

  /** Подписи бесед для выдачи поиска: тип, название, id задачи/письма.
   *  Права НЕ проверяет — вызывающий передаёт только ids из
   *  `readableConversationIds` (чужие id здесь раскрыли бы название). */
  conversationRefs(ids: string[]): Promise<ChatConversationRef[]>;

  /** Id писем из переданного набора, в беседах которых у пользователя есть
   *  непрочитанные сообщения от коллег (#465: метка «Новое в чате»). */
  unreadLetterIds?(userId: string, letterIds: readonly string[]): Promise<ReadonlySet<string>>;
}
