import { FileText, Loader2, Upload, X } from 'lucide-react';
import { useRef, useState } from 'react';
import type { EffectiveSection, MessageAttachment } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { useMessagesLookup } from '../../../chat/message-lookup-api.js';
import { useSendChatMessage } from '../../../chat/send-message.js';
import { uploadAttachment } from '../../../chat/upload-attachment.js';
import { toViewerTarget } from '../../../chat/vault-list.js';
import { useViewerStore } from '../../../files/viewer-store.js';
import { ChatFilePicker } from '../chat-file-picker.js';
import { selectedDraftAttachments, type DraftAttachment } from '../draft-files.js';
import { draftMessageIds, type DraftFile, type WindowDraft } from '../use-window-draft.js';

/**
 * «Файлы итога» (#380): зона «Перетащите файл или выберите» + «Выбрать из
 * чата задачи». Загрузка — существующим потоком вложений чата: сообщение с
 * подписью раздела уходит в беседу задачи, его id — в итог. Отмена окна
 * сообщение не удаляет (файл задачи живёт в её чате, так в issue).
 * #965: выбор и снятие — по каждому вложению, а не по сообщению целиком.
 */
export function ResultFilesSection({
  section,
  conversationId,
  draft,
  addFiles,
  toggleFile,
  detachCarried,
  disabled,
}: {
  section: Extract<EffectiveSection, { kind: 'result_files' }>;
  conversationId: string | null;
  draft: WindowDraft;
  addFiles: (entries: DraftFile[]) => void;
  toggleFile: (messageId: string, attachmentId: string, messageFiles: DraftFile[]) => void;
  detachCarried: (
    messageId: string,
    allAttachmentIds: readonly string[],
    keep: DraftFile[],
  ) => void;
  disabled: boolean;
}) {
  const send = useSendChatMessage(conversationId ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const allIds = draftMessageIds(draft);
  const { data } = useMessagesLookup(conversationId, allIds, conversationId !== null);
  const messages = data?.items ?? [];
  const selected = selectedDraftAttachments(draft, messages);
  const selectedIds = selected.map(({ attachment }) => attachment.id);
  const explicit = new Set(draft.files.map((file) => `${file.messageId}:${file.attachmentId}`));
  const editable = !disabled && conversationId !== null;

  async function upload(files: FileList | File[]) {
    if (!conversationId || uploading) return;
    setUploading(true);
    try {
      const uploaded: MessageAttachment[] = [];
      for (const file of Array.from(files)) {
        const handle = uploadAttachment(file, () => {});
        uploaded.push(await handle.promise);
      }
      if (uploaded.length === 0) return;
      const message = await send.mutateAsync({
        text: section.label || ui.tasks.window.filesLabel,
        attachmentIds: uploaded.map((a) => a.id),
        attachments: uploaded,
      });
      addFiles(
        uploaded.map((attachment) => ({ messageId: message.id, attachmentId: attachment.id })),
      );
    } catch {
      toast.error(ui.chat.uploadFailed);
    } finally {
      setUploading(false);
    }
  }

  /** Снятие одного файла: явный выбор снимается точечно; у перенесённой
   *  ревизии остальные её файлы становятся явным выбором (#965). */
  function removeAttachment({ messageId, attachment }: DraftAttachment) {
    if (explicit.has(`${messageId}:${attachment.id}`)) {
      toggleFile(messageId, attachment.id, []);
      return;
    }
    const carriedAttachments = new Set(draft.carriedAttachments);
    const files = (messages.find((message) => message.id === messageId)?.attachments ?? []).filter(
      (item) => item.kind === 'image' || item.kind === 'video' || item.kind === 'file',
    );
    const hasCarriedExplicit = files.some((item) => carriedAttachments.has(item.id));
    const siblings = hasCarriedExplicit
      ? files.filter((item) => carriedAttachments.has(item.id))
      : files;
    detachCarried(
      messageId,
      files.map((item) => item.id),
      siblings
        .filter((item) => item.id !== attachment.id)
        .map((item) => ({ messageId, attachmentId: item.id })),
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div
        onDragOver={(e) => {
          if (editable) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!editable) return;
          e.preventDefault();
          void upload(e.dataTransfer.files);
        }}
        className={cn(
          'flex min-h-16 items-center justify-center gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground',
          editable ? 'cursor-pointer hover:bg-accent/40' : 'opacity-60',
        )}
        onClick={() => editable && inputRef.current?.click()}
        role="button"
        tabIndex={editable ? 0 : -1}
        aria-label={ui.tasks.window.filesHint}
        onKeyDown={(e) => {
          if (editable && (e.key === 'Enter' || e.key === ' ')) inputRef.current?.click();
        }}
      >
        {uploading ? (
          <Loader2 className="size-4 animate-spin" strokeWidth={1.75} />
        ) : (
          <Upload className="size-4" strokeWidth={1.75} />
        )}
        <span>{ui.tasks.window.filesHint}</span>
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void upload(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {conversationId === null && !disabled ? (
        <p className="text-xs text-muted-foreground">{ui.tasks.window.noConversation}</p>
      ) : (
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="self-start"
              disabled={!editable}
            >
              {ui.tasks.window.chooseFromChat}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            side="bottom"
            align="start"
            collisionPadding={16}
            className="max-h-[min(70vh,32rem)] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto p-2"
          >
            {selected.length > 0 ? (
              <div className="mb-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto border-b border-border pb-2">
                {selected.map((entry) => (
                  <AttachmentChip
                    key={entry.attachment.id}
                    attachment={entry.attachment}
                    onRemove={() => removeAttachment(entry)}
                  />
                ))}
              </div>
            ) : null}
            {conversationId !== null ? (
              <ChatFilePicker
                conversationId={conversationId}
                selected={selectedIds}
                onToggle={(attachmentId, messageId) => {
                  const messageFiles = (
                    messages.find((message) => message.id === messageId)?.attachments ?? []
                  )
                    .filter(
                      (item) =>
                        item.kind === 'image' || item.kind === 'video' || item.kind === 'file',
                    )
                    .map((item) => ({ messageId, attachmentId: item.id }));
                  toggleFile(messageId, attachmentId, messageFiles);
                }}
              />
            ) : null}
          </PopoverContent>
        </Popover>
      )}
      {selected.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((entry) => (
            <AttachmentChip
              key={entry.attachment.id}
              attachment={entry.attachment}
              onRemove={() => removeAttachment(entry)}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Выбранный файл итога: имя открывает просмотр, крестик снимает выбор.
 * Крестик намеренно без подсветки при наведении и нажатии (#965).
 */
function AttachmentChip({
  attachment,
  onRemove,
}: {
  attachment: MessageAttachment;
  onRemove: () => void;
}) {
  return (
    <span className="flex max-w-44 min-w-0 items-center rounded-md border border-border text-xs">
      <button
        type="button"
        onClick={() => useViewerStore.getState().open(toViewerTarget(attachment))}
        className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pl-1.5 text-left transition-colors hover:bg-accent/40"
        title={attachment.name}
      >
        {attachment.kind === 'image' && (attachment.thumbnailUrl ?? attachment.url) ? (
          <img
            src={attachment.thumbnailUrl ?? attachment.url ?? ''}
            alt={attachment.name}
            className="size-6 shrink-0 rounded object-cover"
            loading="lazy"
          />
        ) : (
          <FileText className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        )}
        <span className="min-w-0 truncate">{attachment.name}</span>
      </button>
      <button
        type="button"
        aria-label={`${ui.common.remove}: ${attachment.name}`}
        title={ui.common.remove}
        onClick={onRemove}
        className="shrink-0 cursor-pointer p-1 text-muted-foreground focus:outline-none"
      >
        <X className="size-4" strokeWidth={1.75} />
      </button>
    </span>
  );
}
