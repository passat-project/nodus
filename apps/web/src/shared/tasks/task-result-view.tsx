import { CornerUpLeft, FileText, MessageSquareQuote } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import {
  stripRichTextToPlain,
  TASK_ATTACHMENT_LIMITS,
  ui,
  type ChatMessage,
  type MessageAttachment,
  type TaskResultFile,
} from '@nodus/contracts';

import { requestMessageJump } from '../chat/jump-store.js';
import { MentionChip } from '../chat/mention-chip.js';
import { useMessagesLookup } from '../chat/message-lookup-api.js';
import { toViewerTarget } from '../chat/vault-list.js';
import { useViewerHost } from '../files/viewer-host.js';
import type { ViewerTarget } from '../files/viewer-store.js';
import { formatBytes, plural } from '../lib/format.js';
import { RichTextView } from '../rich-text/rich-text-view.js';

/** Данные записи результата для показа (общая форма DTO задачи, списка всех итогов и блока сдачи). */
export interface TaskResultViewData {
  text: string;
  messageIds: string[];
  /** Выбранные вложения сообщений (#965); пусто — все вложения сообщений. */
  attachmentIds?: string[];
  /** Прямые файлы результата (#1848). */
  files?: TaskResultFile[];
}

/** Унифицированное вложение результата для рендера кликабельной плитки с превью и размером. */
interface NormalizedResultFile {
  key: string;
  name: string;
  size: number;
  thumbUrl: string | null;
  target: ViewerTarget;
}

/** Нормализует текст для сравнения (дедупликация текста мигрированных/старых итогов из сообщений чата). */
function normalizeForCompare(raw: string): string {
  return stripRichTextToPlain(raw).replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Преобразует прямой файл результата в цель просмотрщика. */
function viewerTargetFromResultFile(file: TaskResultFile): ViewerTarget {
  return {
    fileId: file.fileId,
    name: file.name,
    mime: file.mime,
    size: file.size,
    url: file.url,
    pdfUrl: file.pdfUrl,
    previewKind: file.previewKind,
  };
}

/**
 * Итог работы (результат задачи, #380, #1848):
 * - форматированный текст без сырого Markdown с поддержкой `@упоминаний`;
 * - цитата сообщения-источника в чате без дублирования текста + кликабельный переход к сообщению;
 * - кликабельные плитки файлов (прямые файлы результата + вложения отмеченных сообщений) с превью и размером.
 */
export function TaskResultView({
  result,
  conversationId,
  prefetchedMessages,
  onOpenChat,
  className,
}: {
  result: TaskResultViewData;
  conversationId: string | null;
  /** Предзагруженная батч-карта сообщений чата (в списке «Все результаты» убирает N+1 `/messages/lookup`). */
  prefetchedMessages?: ReadonlyMap<string, ChatMessage>;
  /** Активирует вкладку чата перед прыжком к сообщению-источнику (если чат скрыт/на мобильном). */
  onOpenChat?: () => void;
  className?: string;
}) {
  const useBatch = prefetchedMessages !== undefined;
  const { data } = useMessagesLookup(
    conversationId,
    result.messageIds,
    !useBatch && conversationId !== null && result.messageIds.length > 0,
  );
  const messages = useMemo(() => {
    if (prefetchedMessages !== undefined) {
      const list: ChatMessage[] = [];
      for (const id of result.messageIds) {
        const msg = prefetchedMessages.get(id);
        if (msg) list.push(msg);
      }
      return list;
    }
    return data?.items ?? [];
  }, [data?.items, prefetchedMessages, result.messageIds]);
  const renderMention = useCallback(
    (id: string, label: string) => <MentionChip id={id} label={label} />,
    [],
  );

  // Собираем вложения из прямых файлов результата + вложений отмеченных сообщений (без дублей по fileId).
  const files = useMemo<NormalizedResultFile[]>(() => {
    const seenFileIds = new Set<string>();
    const list: NormalizedResultFile[] = [];

    for (const file of result.files ?? []) {
      seenFileIds.add(file.fileId);
      const isThumb =
        file.previewKind === 'image' && file.size <= TASK_ATTACHMENT_LIMITS.imageThumbMaxBytes;
      list.push({
        key: `direct:${file.id}`,
        name: file.name,
        size: file.size,
        thumbUrl: isThumb ? file.url : null,
        target: viewerTargetFromResultFile(file),
      });
    }

    const selectedAttachments = new Set(result.attachmentIds ?? []);
    for (const message of messages) {
      const msgFiles = message.attachments.filter(
        (attachment) =>
          attachment.kind === 'image' || attachment.kind === 'video' || attachment.kind === 'file',
      );
      const chosen = msgFiles.filter((attachment) => selectedAttachments.has(attachment.id));
      const effective = chosen.length > 0 ? chosen : msgFiles;
      for (const att of effective) {
        if (att.fileId && seenFileIds.has(att.fileId)) continue;
        if (att.fileId) seenFileIds.add(att.fileId);
        list.push(fromMessageAttachment(att));
      }
    }
    return list;
  }, [messages, result.attachmentIds, result.files]);

  const normalizedResultText = useMemo(() => normalizeForCompare(result.text), [result.text]);

  const handleJump = useCallback(
    (message: ChatMessage) => {
      if (!conversationId) return;
      onOpenChat?.();
      requestMessageJump(conversationId, message.id, message.threadRootId);
    },
    [conversationId, onOpenChat],
  );

  const hasText = result.text.trim().length > 0;

  return (
    <div className={className}>
      {hasText ? (
        <RichTextView
          markdown={result.text}
          density="card"
          enableMentions
          renderMention={renderMention}
        />
      ) : null}

      {messages.length > 0 ? (
        <div className={hasText ? 'mt-2 flex flex-col gap-1.5' : 'flex flex-col gap-1.5'}>
          {messages.map((message) => {
            const msgText = message.text.trim();
            const selectedAtts = new Set(result.attachmentIds ?? []);
            // Если результат содержит собственный текст и явно выбранные файлы этого сообщения
            // (например, при загрузке файла в «Файлы итога» или новой версии итога с сохранённым
            // файлом, #2090), не показываем текст сообщения-носителя как отдельную цитату.
            const isFileCarrierOnly =
              hasText &&
              selectedAtts.size > 0 &&
              message.attachments.some((att) => selectedAtts.has(att.id));
            if (isFileCarrierOnly) return null;

            const isDuplicate =
              hasText &&
              msgText.length > 0 &&
              normalizeForCompare(msgText) === normalizedResultText;
            const showQuoteText = msgText.length > 0 && !isDuplicate;

            const sourceLink = conversationId ? (
              <button
                type="button"
                onClick={() => handleJump(message)}
                className="inline-flex w-fit cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <CornerUpLeft className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                <span>{ui.tasks.resultJumpToMessage}</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <MessageSquareQuote className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                <span>{ui.tasks.resultSourceMessageLabel}</span>
              </span>
            );

            if (!showQuoteText) {
              return <div key={message.id}>{sourceLink}</div>;
            }

            return (
              <div
                key={message.id}
                className="flex flex-col gap-1 rounded-lg border border-border/70 bg-background/50 px-2.5 py-2"
              >
                <RichTextView
                  markdown={msgText}
                  density="card"
                  enableMentions
                  renderMention={renderMention}
                />
                {sourceLink}
              </div>
            );
          })}
        </div>
      ) : null}

      {files.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {files.map((file) => (
            <ResultAttachmentTile key={file.key} file={file} />
          ))}
        </div>
      ) : null}

      {messages.length === 0 && result.messageIds.length > 0 ? (
        <p className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <MessageSquareQuote className="size-4 shrink-0" strokeWidth={1.75} />
          {result.messageIds.length}{' '}
          {plural(result.messageIds.length, ui.tasks.resultMessagesForms)}
        </p>
      ) : null}
    </div>
  );
}

/** Преобразует вложение сообщения чата в нормализованную плитку файла результата. */
function fromMessageAttachment(attachment: MessageAttachment): NormalizedResultFile {
  const isImage = attachment.kind === 'image';
  return {
    key: `msg:${attachment.id}`,
    name: attachment.name,
    size: attachment.size,
    thumbUrl: isImage ? (attachment.thumbnailUrl ?? attachment.url ?? null) : null,
    target: toViewerTarget(attachment),
  };
}

/** Кликабельная плитка файла итога с превью (для фото) или иконкой, именем и размером. */
function ResultAttachmentTile({ file }: { file: NormalizedResultFile }) {
  const viewer = useViewerHost();
  return (
    <button
      type="button"
      onClick={() => viewer.open(file.target)}
      className="group flex max-w-56 min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-border bg-background/70 p-1.5 pr-2.5 text-left transition-colors hover:border-primary/45 hover:bg-accent/50"
      title={file.name}
    >
      {file.thumbUrl ? (
        <img
          src={file.thumbUrl}
          alt={file.name}
          className="size-10 shrink-0 rounded-md object-cover"
          loading="lazy"
          decoding="async"
        />
      ) : (
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted">
          <FileText className="size-4 text-muted-foreground" strokeWidth={1.75} />
        </span>
      )}
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-xs font-medium text-foreground">{file.name}</span>
        {file.size > 0 ? (
          <span className="font-mono text-label-xs text-muted-foreground tabular-nums">
            {formatBytes(file.size)}
          </span>
        ) : null}
      </span>
    </button>
  );
}
