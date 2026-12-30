import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { ErrorCode, errorMessages, KB_LIMITS, ui, type KbPageAttachment } from '@nodus/contracts';
import { toast } from 'sonner';

import {
  handleSmartRichPaste,
  RichTextPasteBar,
  useRichTextPasteControlRef,
  useRichTextPasteOffer,
} from '../../../shared/rich-text/rich-text-extensions.js';

import { KbBubbleMenu } from './kb-bubble-menu.js';
import { createKbEditorExtensions } from './kb-editor-extensions.js';
import {
  hydrateKbEditorMarkdown,
  KbEditorFooter,
  KbVersionConflictBanner,
  normalizeKbEditorMarkdown,
  type KbVersionConflictInfo,
} from './kb-editor-helpers.js';
import { KbEditorToolbar } from './kb-editor-toolbar.js';
import { detectKbSlashState, KbSlashMenu, type SlashMenuState } from './kb-slash-menu.js';
import '../../../shared/rich-text/rich-text.css';
import './kb-editor.css';

export type { KbVersionConflictInfo } from './kb-editor-helpers.js';

const t = ui.kb;

export interface KbEditorProps {
  initialTitle: string;
  initialMarkdown: string;
  attachments: readonly KbPageAttachment[];
  saving: boolean;
  conflict: KbVersionConflictInfo | null;
  onSave: (payload: {
    title: string;
    contentMarkdown: string;
    changeNote: string | null;
    forceOverwrite?: boolean;
  }) => Promise<void>;
  onCancel: () => void;
  onLoadFresh: () => void;
  onUploadFile: (file: File) => Promise<KbPageAttachment>;
  onDirtyChange?: (dirty: boolean) => void;
}

/**
 * Визуальный WYSIWYG-редактор статей БЗ на базе Tiptap v3 + `@tiptap/markdown` (#1208).
 * Поддерживает заголовки, таблицы, чек-листы, выноски, вставку картинок из буфера (`Ctrl+V`),
 * слэш-меню `/`, режим исходного Markdown и обработку конфликтов версий 409.
 */
export function KbEditor({
  initialTitle,
  initialMarkdown,
  attachments,
  saving,
  conflict,
  onSave,
  onCancel,
  onLoadFresh,
  onUploadFile,
  onDirtyChange,
}: KbEditorProps) {
  const [title, setTitle] = useState(initialTitle);
  const [changeNote, setChangeNote] = useState('');
  const [mode, setMode] = useState<'visual' | 'markdown'>('visual');
  const [rawMarkdown, setRawMarkdown] = useState(initialMarkdown);
  // Актуальный markdown для восстановления редактора Tiptap v3 после скрытия в `<Activity>` (#1992):
  // `@tiptap/react` вызывает `scheduleDestroy()` при cleanup, и при возврате `useEditor` пересоздаётся.
  const latestMarkdownRef = useRef(initialMarkdown);
  const [bodyEdited, setBodyEdited] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [slashState, setSlashState] = useState<SlashMenuState | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const pasteControlRef = useRichTextPasteControlRef();
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const uploadedAttachmentsRef = useRef<KbPageAttachment[]>([]);
  /** Проверяет, принадлежит ли URL изображения подтверждённым вложениям текущей статьи (ADR-0059). */
  const isAllowedImageUrl = useCallback((src: string) => {
    const trimmed = src.trim();
    if (!trimmed) return false;
    return (
      attachmentsRef.current.some((a) => a.url === trimmed) ||
      uploadedAttachmentsRef.current.some((a) => a.url === trimmed)
    );
  }, []);
  const extensions = useMemo(
    () => createKbEditorExtensions(isAllowedImageUrl, t.editorPlaceholder),
    [isAllowedImageUrl],
  );

  const allAttachments = useMemo(
    () => [...attachments, ...uploadedAttachmentsRef.current],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- обновляется вместе с attachments/uploadingImage
    [attachments, uploadingImage],
  );

  const initialHydrated = useMemo(
    () => hydrateKbEditorMarkdown(latestMarkdownRef.current, attachments),
    // Инициализируемся при первом входе; восстановление после `<Activity>` идёт ниже из `latestMarkdownRef`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const handleImageUpload = useCallback(
    async (file: File, targetEditor: ReturnType<typeof useEditor>) => {
      if (file.size > KB_LIMITS.fileMaxBytes) {
        toast.error(errorMessages[ErrorCode.KB_FILE_TOO_LARGE]);
        return;
      }
      setUploadingImage(true);
      try {
        const uploaded = await onUploadFile(file);
        uploadedAttachmentsRef.current = [...uploadedAttachmentsRef.current, uploaded];
        if (targetEditor && mode === 'visual') {
          targetEditor.chain().focus().setImage({ src: uploaded.url, alt: uploaded.name }).run();
        } else {
          setBodyEdited(true);
          setRawMarkdown((prev) => `${prev}\n\n![${uploaded.name}](${uploaded.token})\n`);
        }
        toast.success(t.fileUploaded);
      } finally {
        setUploadingImage(false);
      }
    },
    [mode, onUploadFile],
  );

  /** Обрабатывает вставку или перетаскивание изображений в визуальный редактор БЗ. */
  const uploadDroppedImages = (list: FileList | undefined, event: Event): boolean => {
    const files = Array.from(list ?? []).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) return false;
    event.preventDefault();
    files.forEach((file) => void handleImageUpload(file, editor));
    return true;
  };

  const editor = useEditor({
    // Ререндер на транзакции обязателен в Tiptap v3 для актуального состояния тулбара,
    // меню действий таблицы (строки/столбцы) и плавающей панели выделения.
    shouldRerenderOnTransaction: true,
    extensions,
    content: initialHydrated,
    contentType: 'markdown',
    editorProps: {
      attributes: {
        class: 'kb-prosemirror',
      },
      handlePaste: (_view, event) => {
        if (uploadDroppedImages(event.clipboardData?.files, event)) return true;
        const plain = event.clipboardData?.getData('text/plain') ?? '';
        const html = event.clipboardData?.getData('text/html') ?? '';
        return handleSmartRichPaste(editorRef.current, event, plain, html, {
          plainOnly: pasteControlRef.current.consumePlainPasteIntent(),
          onOffer: pasteControlRef.current.showOffer,
        });
      },
      handleKeyDown: (_view, event) => {
        pasteControlRef.current.markPlainPasteIntent(event);
        return false;
      },
      handleDrop: (_view, event) => uploadDroppedImages(event.dataTransfer?.files, event),
    },
    onUpdate: ({ editor: current, transaction }) => {
      if (transaction.docChanged) setBodyEdited(true);
      const md = normalizeKbEditorMarkdown(current.getMarkdown(), [
        ...attachmentsRef.current,
        ...uploadedAttachmentsRef.current,
      ]);
      latestMarkdownRef.current = md;
      setRawMarkdown(md);
      setSlashState(detectKbSlashState(current));
    },
  });

  editorRef.current = editor;
  const pasteOffer = useRichTextPasteOffer(editor, pasteControlRef);

  // Защита от потери правок в `<Activity>` (#1992, `puckeditor/puck#1865`): когда Tiptap v3
  // пересоздаёт `editor` после `scheduleDestroy()`, возвращаем актуальный `latestMarkdownRef`.
  const prevEditorRef = useRef<typeof editor>(null);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const isRecreated = prevEditorRef.current !== null && prevEditorRef.current !== editor;
    prevEditorRef.current = editor;
    if (!isRecreated) return;
    const hydrated = hydrateKbEditorMarkdown(latestMarkdownRef.current, [
      ...attachmentsRef.current,
      ...uploadedAttachmentsRef.current,
    ]);
    editor.commands.setContent(hydrated, { contentType: 'markdown', emitUpdate: false });
  }, [editor]);

  const isDirty = title.trim() !== initialTitle.trim() || bodyEdited;
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const handleModeChange = (nextMode: 'visual' | 'markdown') => {
    if (nextMode === mode || !editor || editor.isDestroyed) return;
    setSlashState(null);
    pasteOffer.dismissOffer();
    if (nextMode === 'markdown') {
      const md = normalizeKbEditorMarkdown(editor.getMarkdown(), allAttachments);
      latestMarkdownRef.current = md;
      setRawMarkdown(md);
    } else {
      latestMarkdownRef.current = rawMarkdown;
      const hydrated = hydrateKbEditorMarkdown(rawMarkdown, allAttachments);
      editor.commands.setContent(hydrated, { contentType: 'markdown', emitUpdate: false });
    }
    setMode(nextMode);
  };

  const triggerSave = useCallback(
    async (forceOverwrite = false) => {
      const trimmedTitle = title.trim();
      if (!trimmedTitle) return;
      const rawSource =
        mode === 'visual' && editor && !editor.isDestroyed ? editor.getMarkdown() : rawMarkdown;
      const contentMarkdown = normalizeKbEditorMarkdown(rawSource, [
        ...attachmentsRef.current,
        ...uploadedAttachmentsRef.current,
      ]);
      await onSave({
        title: trimmedTitle,
        contentMarkdown,
        changeNote: changeNote.trim() || null,
        forceOverwrite,
      });
    },
    [changeNote, editor, mode, onSave, rawMarkdown, title],
  );

  // Горячая клавиша Ctrl+S / ⌘+S для быстрого сохранения статьи.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!saving) void triggerSave(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saving, triggerSave]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
      {conflict ? (
        <KbVersionConflictBanner
          conflict={conflict}
          saving={saving}
          onLoadFresh={onLoadFresh}
          onOverwrite={() => void triggerSave(true)}
        />
      ) : null}

      <KbEditorToolbar
        editor={editor}
        mode={mode}
        onModeChange={handleModeChange}
        onPickImage={() => fileInputRef.current?.click()}
        uploadingImage={uploadingImage}
      />

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void handleImageUpload(file, editor);
        }}
      />

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-3xl space-y-4">
          <input
            type="text"
            value={title}
            maxLength={KB_LIMITS.pageTitleMax}
            placeholder={t.titlePlaceholder}
            onChange={(event) => setTitle(event.target.value)}
            className="w-full border-none bg-transparent text-2xl font-semibold text-foreground outline-none placeholder:text-muted-foreground/60"
          />

          {mode === 'visual' ? (
            <div className="min-h-[22rem]">
              <EditorContent editor={editor} />
              <RichTextPasteBar
                {...pasteOffer.barProps}
                className="mt-2 rounded-lg border border-border/70"
              />
              {editor ? (
                <>
                  <KbBubbleMenu editor={editor} />
                  <KbSlashMenu
                    editor={editor}
                    state={slashState}
                    onClose={() => setSlashState(null)}
                    onPickImage={() => fileInputRef.current?.click()}
                  />
                </>
              ) : null}
            </div>
          ) : (
            <textarea
              aria-label={t.modeMarkdown}
              value={rawMarkdown}
              onChange={(event) => {
                setBodyEdited(true);
                latestMarkdownRef.current = event.target.value;
                setRawMarkdown(event.target.value);
              }}
              rows={20}
              spellCheck={false}
              className="min-h-[24rem] w-full resize-y rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs leading-relaxed text-foreground outline-none focus:border-ring focus:ring-1 focus:ring-ring/30"
            />
          )}
        </div>
      </div>

      <KbEditorFooter
        changeNote={changeNote}
        onChangeNote={setChangeNote}
        saving={saving}
        isDirty={isDirty}
        canSave={Boolean(title.trim())}
        onCancel={onCancel}
        onSave={() => void triggerSave(false)}
      />
    </div>
  );
}
