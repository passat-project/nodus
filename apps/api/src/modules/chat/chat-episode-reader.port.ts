/**
 * Read-порт эпизодов и тредов чата для векторной индексации `search_chunks` (#1269, ADR-0012/ADR-0062).
 *
 * Изоляция модулей (I3/I6): модуль `search` не читает таблицы `messages`/`conversations` напрямую;
 * всю выборку сообщений, проверку конфиденциальности (ADR-0050) и разрешение имён авторов
 * выполняет владелец (`chat`) и экспортирует через `ChatPortsModule`.
 */

/** Детерминированная пауза разрыва эпизода основной ленты (12 мин). */
export const CHAT_EPISODE_DEFAULT_GAP_MS = 12 * 60_000;
/** Размер детерминированного UTC-бакета (60 мин), гарантирующего инвариантность границ марафонов. */
export const CHAT_EPISODE_BUCKET_MS = 60 * 60_000;
/** Размер 10-минутного UTC-подбакета для синхронизации фазы при ультра-марафоне (> 600 сообщений/час, #1269). */
export const CHAT_EPISODE_SUB_BUCKET_MS = 10 * 60_000;

/** Проверяет, проходит ли между `prevAt` и `currAt` граница эпизода (пауза `> gapMs` или смена UTC-бакета). */
export function isChatEpisodeBoundary(
  prevAt: Date,
  currAt: Date,
  gapMs = CHAT_EPISODE_DEFAULT_GAP_MS,
  bucketMs = CHAT_EPISODE_BUCKET_MS,
): boolean {
  const prevMs = prevAt.getTime();
  const currMs = currAt.getTime();
  return (
    Math.abs(currMs - prevMs) > gapMs ||
    Math.floor(currMs / bucketMs) !== Math.floor(prevMs / bucketMs)
  );
}

/** Метаданные беседы после fail-closed проверки ADR-0050. */
export interface ChatConversationMeta {
  type:
    'direct' | 'group' | 'project_channel' | 'project_chat' | 'project_node' | 'task' | 'letter';
  label: string;
  confidential: boolean;
  deleted: boolean;
}

/** Одно живое индексируемое сообщение в составе эпизода или треда чата. */
export interface ChatEpisodeMessage {
  id: string;
  conversationId: string;
  seq: number;
  threadRootId: string | null;
  authorId: string;
  /** Короткое отображаемое имя автора для контекста диалога (например, «Иванов Иван»). */
  authorName: string;
  /** Основной очищенный текст сообщения (`stripMentionTokens`) + расшифровки голосовых. */
  primaryText: string;
  /** Имена прикреплённых файлов (без стикеров и `voice.ogg`). */
  attachmentNames: string[];
  createdAt: Date;
  updatedAt: Date;
}

/** Снимок скоупа беседы (окно основной ленты или тред) для сборки чанков. */
export interface ChatEpisodeScopeSnapshot {
  conversationId: string;
  /** `null` для основной ленты; UUID корня для треда. */
  threadRootId: string | null;
  conversationType: ChatConversationMeta['type'];
  /** Человекочитаемая подпись беседы для `contextPrefix` (пусто для `direct`). */
  conversationLabel: string;
  /** Беседа принадлежит конфиденциальному письму или задаче (ADR-0050: 0 векторов). */
  confidential: boolean;
  /** Беседа либо родительское письмо/задача удалены (0 векторов). */
  deleted: boolean;
  /** Живое корневое сообщение треда (только для контекста 0-го окна треда, НЕ входит в `clusterMessageIds`). */
  threadRootMessage: ChatEpisodeMessage | null;
  /** Живые индексируемые сообщения скоупа в строгом хронологическом порядке (`seq ASC`). */
  messages: ChatEpisodeMessage[];
  /** Все ID сообщений, охваченных этим окном (для инкрементальной очистки устаревших чанков). */
  coveredMessageIds: string[];
  /** `true`, если часовой марафон превысил защитный потолок выборки (нельзя удалять чанки за пределами окна). */
  truncated?: boolean;
  /** `true`, если ультра-марафон (> 600/час) требует нарезки по 10-мин UTC-подбакетам (#1269). */
  splitBySubBucket?: boolean;
  /** Граница UTC (ms), строго ДО которой сообщения режутся по 10-мин подбакетам, а ПОСЛЕ — по 60-мин часам (#1269). */
  subBucketBeforeMs?: number;
  /** `true`, если усечённый тред (> 400 ответов) содержит первый эпизод от начала треда (сохраняет `rootSnippet`, #1269). */
  isThreadHead?: boolean;
}

/** Маршрутизация события сообщения на затронутые скоупы пересборки эпизодов/тредов. */
export interface ChatMessageEmbedTarget {
  conversationId: string;
  threadRootId: string | null;
  /** Есть ли у сообщения живые ответы в треде (правка/удаление корня обновляет и тред). */
  hasThreadReplies: boolean;
  /** Принадлежит ли беседа конфиденциальной или удалённой сущности (ADR-0050). */
  confidential: boolean;
}

/** Страница живых сообщений основной ленты беседы для потокового бэкфилла. */
export interface ChatMainFeedBatch {
  conversationId: string;
  conversationType: ChatConversationMeta['type'];
  conversationLabel: string;
  confidential: boolean;
  deleted: boolean;
  messages: ChatEpisodeMessage[];
  /** Следующий курсор `seq` (`null`, если лента дочитана до конца). */
  nextAfterSeq: number | null;
}

export const CHAT_EPISODE_READER = Symbol('CHAT_EPISODE_READER');

export interface ChatEpisodeReader {
  /** Определяет затронутые скоупы (лента/тред) и статус ADR-0050 по ID сообщения. */
  resolveMessageTargets(messageId: string): Promise<ChatMessageEmbedTarget | null>;

  /** Легковесная проверка метаданных, конфиденциальности и удаления беседы (без загрузки сообщений). */
  loadConversationMeta(conversationId: string): Promise<ChatConversationMeta>;

  /** Загружает снимок треда (живой корень + живые ответы; для длинного треда > 400 поддерживает `pivotMessageId`) с проверкой ADR-0050. */
  loadThreadScope(
    conversationId: string,
    threadRootId: string,
    opts?: { pivotMessageId?: string },
  ): Promise<ChatEpisodeScopeSnapshot>;

  /** Загружает замкнутое временное окно основной ленты с выравниванием по `isChatEpisodeBoundary`. */
  loadMainWindowScope(
    conversationId: string,
    opts: { pivotMessageId?: string; gapMs: number },
  ): Promise<ChatEpisodeScopeSnapshot>;

  /** Перечитывает актуальное состояние конкретного набора сообщений ленты (TOCTOU-проверка пачки бэкфилла). */
  loadMainMessagesByIds(
    conversationId: string,
    messageIds: readonly string[],
  ): Promise<ChatEpisodeMessage[]>;

  /** Постранично читает основную ленту беседы для потокового бэкфилла (`seq > afterSeq`). */
  loadMainFeedBatch(
    conversationId: string,
    afterSeq: number | null,
    limit: number,
  ): Promise<ChatMainFeedBatch>;

  /** Постранично возвращает отсортированные ID корней тредов беседы (`threadRootId > afterRootId`, I7). */
  listThreadRootIds(
    conversationId: string,
    afterRootId?: string | null,
    limit?: number,
  ): Promise<string[]>;
}
