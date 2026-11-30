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
import { draftMessageIds, type WindowDraft } from '../use-window-draft.js';

/**
 * «Файлы итога» (#380): зона «Перетащите файл или выберите» + «Выбрать из
 * чата задачи». Загрузка — существующим потоком вложений чата: сообщение с
 * подписью раздела уходит в беседу задачи, его id — в итог. Отмена окна
 * сообщение не удаляет (файл задачи живёт в её чате, так в issue).
 */
export function ResultFilesSection({
  section,
  conversationId,
  draft,
  addFiles,
  toggleFile,
  disabled,
}: {
  section: Extract<EffectiveSection, { kind: 'result_files' }>;
  conversationId: string | null;
  draft: WindowDraft;
  addFiles: (messageIds: string[]) => void;
  toggleFile: (messageId: string) => void;
  disabled: boolean;
}) {
  const send = useSendChatMessage(conversationId ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const allIds = draftMessageIds(draft);
  const { data } = useMessagesLookup(conversationId, allIds, conversationId !== null);
  const attachments = (data?.items ?? []).flatMap((message) =>
    message.attachments
      .filter((a) => a.kind === 'image' || a.kind === 'video' || a.kind === 'file')
      .map((attachment) => ({ attachment, messageId: message.id })),
  );
  const selectedFiles = new Set(draft.files);
  const pickerAttachments = attachments.filter(({ messageId }) => selectedFiles.has(messageId));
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
      addFiles([message.id]);
    } catch {
      toast.error(ui.chat.uploadFailed);
    } finally {
      setUploading(false);
    }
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
            className="w-[min(32rem,calc(100vw-2rem))] p-2"
          >
            {pickerAttachments.length > 0 ? (
              <div className="mb-2 flex flex-wrap gap-1.5 border-b border-border pb-2">
                {pickerAttachments.map(({ attachment, messageId }) => (
                  <AttachmentChip
                    key={attachment.id}
                    attachment={attachment}
                    onRemove={() => toggleFile(messageId)}
                  />
                ))}
              </div>
            ) : null}
            {conversationId !== null ? (
              <ChatFilePicker
                conversationId={conversationId}
                selected={draft.files}
                onToggle={toggleFile}
              />
            ) : null}
          </PopoverContent>
        </Popover>
      )}
      {attachments.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {attachments.map(({ attachment, messageId }) => (
            <AttachmentChip
              key={attachment.id}
              attachment={attachment}
              onRemove={() => toggleFile(messageId)}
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
