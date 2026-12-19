import { Paperclip } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { plural } from '../lib/format.js';
import { desktopWindowFocus } from '../desktop/desktop-bridge-window.js';
import { RichTextToolbar } from '../rich-text/rich-text-toolbar.js';
import { attachPreviewImages, hasAttachPreview } from './attach-preview.js';
import { AttachSendRow } from './attach-send-row.js';
import { EMPTY_DRAFT, useChatDrafts } from './chat-drafts.js';
import { ComposerFormatToggleButton } from './chat-composer-format-toggle.js';
import { ComposerEditNotifyButton } from './composer-edit-notify.js';
import { addFiles, replaceFile } from './composer-files.js';
import { useAttachSendDialog } from './dialog-stores.js';
import { ImageLightbox } from './image-lightbox.js';
import { ComposerBanner } from './composer-banner.js';
import { FileDropOverlay, useFileDrop } from './feed-dropzone.js';
import { RichChatField, type RichChatFieldHandle } from './rich-chat-field.js';
import { scopeConversationOf, scopeEditNotifyAllowed } from './scope-conversations.js';
import { useAttachSend } from './use-attach-send.js';

/**
 * Окно отправки вложений (#144, референсы Telegram/Bitrix, вердикт владельца
 * 29.09.2026): любое прикрепление открывает окно вместо трея у строки ввода.
 * Строки — превью/иконка, имя, размер, drag-сортировка за точки, снятие;
 * «Добавить» — ещё файлы; подпись — ОТДЕЛЬНОЕ поле окна (не дублируется
 * онлайн в композер; отмена возвращает текст черновиком — семантика
 * Telegram). Футер БЕЗ разделителей (канон nodus-ui §37): Добавить / Отмена
 * / Отправить. Отправка — через реестр submit-функций хостов
 * (submit-registry): оптимистичность, reply и threadRootId не дублируются.
 * Ошибка отправки окно НЕ закрывает — файлы и текст живы, повтор возможен
 * (#123). Супер-курсор: при открытии фокус на подписи, drag-ручка фокус не
 * забирает (каретка живёт и во время сортировки), после закрытия — возврат
 * в композер (dialog-hosts).
 *
 * @упоминания подписи (#239, вердикт владельца — «во всех полях ввода без
 * исключений»): автокомплит + чипы как в композере — подпись хранит WIRE-текст
 * (токены), окно держит ЛОКАЛЬНЫЙ реестр чипов (видимый текст без разметки);
 * открытие разбирает wire → display+реестр, отправка пересобирает wire,
 * отмена возвращает черновику через restoreFromWire (чипы не теряются).
 *
 * Цитата ответа над списком файлов (#288, паритет Telegram): ответ, активный
 * в композере, виден и в окне — плашка ComposerBanner (без прыжка: за
 * модалом лента не видна); крестик снимает ответ в черновике (гаснет и в
 * композере). На полёте отправки цитата живёт снапшотом flightReply — как
 * строки flightItems (#248).
 */
// Подпись с @упоминаниями — use-caption-mentions.ts, отправка/отмена —
// use-attach-send.ts, превью — attach-preview.ts; здесь — разметка окна и
// супер-курсор.

export function AttachSendDialogHost() {
  const scope = useAttachSendDialog((s) => s.scope);
  const close = useAttachSendDialog((s) => s.close);
  const caption = useAttachSendDialog((s) => s.caption);
  const setCaption = useAttachSendDialog((s) => s.setCaption);
  const draft = useChatDrafts((s) => (scope ? (s.drafts[scope] ?? EMPTY_DRAFT) : EMPTY_DRAFT));
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  // «Заменить вложение» (#188): строка, на которую подменяет следующий
  // выбранный файл (скрытый инпут окна один на все источники).
  const [replaceTarget, setReplaceTarget] = useState<string | null>(null);
  // Инлайн-правка имени строки (#188, вердикт владельца 04.10): супер-курсор
  // временно погашен — каретка в поле имени; после применения/отката —
  // возврат в подпись. Ref — чтобы фокус-хендлеры без ре-рендера видели.
  const [renameActive, setRenameActive] = useState(false);
  const renameActiveRef = useRef(false);
  renameActiveRef.current = renameActive;
  // Синхронный флаг старта правки имени (приёмка 13.11): setState коммитится
  // не мгновенно, а rAF-возврат каретки успевал кадром раньше и выдёргивал
  // фокус из поля имени — blur применял старое имя. ref ставим ДО setState.
  const draggingRef = useRef<string | null>(null);
  const richHandleRef = useRef<RichChatFieldHandle | null>(null);
  const mentionOpenRef = useRef(false);
  const [captionEditor, setCaptionEditor] = useState<Editor | null>(null);
  const [toolbarOpen, setToolbarOpen] = useState(false);
  // Супер-курсор окна (#241, #1681): как только Tiptap-редактор подписи готов,
  // ставим DOM-фокус и каретку в конец уже переехавшего текста синхронно.
  // Если окно ОС ещё неактивно (внешний дроп из Проводника/Total Commander с
  // другого монитора), запрашиваем системный фокус один раз и дожимаем
  // каретку при первом возврате `focus` — последующие уходы пользователя в
  // другие окна не перехватываем.
  useEffect(() => {
    if (!captionEditor || captionEditor.isDestroyed || renameActiveRef.current) return;
    const placeCaret = () => {
      if (captionEditor.isDestroyed || renameActiveRef.current) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        active !== captionEditor.view.dom &&
        active.closest('textarea, input, [contenteditable="true"]')
      ) {
        return;
      }
      captionEditor.view.dom.focus({ preventScroll: true });
      if (captionEditor.state.selection.empty) {
        captionEditor.commands.setTextSelection(captionEditor.state.doc.content.size);
      }
    };
    placeCaret();
    if (typeof document === 'undefined' || document.hasFocus()) return;
    window.focus();
    desktopWindowFocus();
    const onWindowFocus = () => {
      placeCaret();
      window.removeEventListener('focus', onWindowFocus);
    };
    window.addEventListener('focus', onWindowFocus);
    // Снимаем одноразовую подписку, если браузер проигнорировал window.focus():
    // поздний ручной клик в середину текста не должен переносить каретку в конец.
    const expiry = window.setTimeout(() => {
      window.removeEventListener('focus', onWindowFocus);
    }, 500);
    return () => {
      window.clearTimeout(expiry);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [captionEditor]);
  const fileRef = useRef<HTMLInputElement>(null);
  const { items, shownReply, editMode, sending, sendHint, limit, canSend, cancelAll, send } =
    useAttachSend({
      scope,
      draft,
      caption,
      close,
    });
  // Дроп файлов прямо в открытое окно (#716, канон Telegram/Discord): тот же
  // приём, что у ленты (guard внутренних драгов #242), но обработчики — на
  // контейнере диалога: обёртка стала бы лишним grid-элементом окна.
  const drop = useFileDrop((files) => {
    if (scope) addFiles(scope, files);
  });

  function handleRenameMode(active: boolean) {
    // ref СНАЧАЛА: все rAF/blur-страховки супер-курсора читают его, а не
    // ещё не закоммиченный state (гонка «правка имени применяется сама»).
    renameActiveRef.current = active;
    setRenameActive(active);
    if (!active) refocusCaption();
  }

  // Картинки окна — локальные objectURL новых загрузок ИЛИ серверные
  // превью строк правимого сообщения (#188); лайтбокс смотрит их же.
  const previewImages = attachPreviewImages(items);
  const previewIndex = (localId: string) => previewImages.findIndex((p) => p.id === localId);

  if (!scope) return null;

  // Живой реордер БЕЗ dnd-kit (вердикт 29.09.2026): PointerSensor dnd-kit
  // подавляет каретку/выделение в полях на всё время drag — супер-курсор
  // подписи умирал. Наша механика: строки меняются местами в DOM прямо во
  // время drag по elementsFromPoint, ничего не уезжает за пределы списка.
  function handleDragMove(x: number, y: number) {
    const dragging = draggingRef.current;
    if (!scope || !dragging) return;
    const under = (document.elementsFromPoint(x, y) as HTMLElement[])
      .map((el) => el.closest('[data-attach-row]'))
      .find(Boolean) as HTMLElement | undefined;
    const overId = under?.dataset.attachRow;
    if (!overId || overId === dragging) return;
    const itemsNow = (useChatDrafts.getState().drafts[scope] ?? EMPTY_DRAFT).attachments;
    const from = itemsNow.findIndex((i) => i.localId === dragging);
    const to = itemsNow.findIndex((i) => i.localId === overId);
    if (from >= 0 && to >= 0) useChatDrafts.getState().reorderAttachments(scope, from, to);
  }

  /** Фокус подписи с кареткой В КОНЦЕ текста (#241): при открытии окна текст
   *  композера уже переехал в подпись — «начало строки» заставляло вручную
   *  переносить курсор, чтобы продолжить писать. Единая точка для всех
   *  возвратов фокуса (открытие, кража клика, drag-сортировка, лайтбокс). */
  function focusCaption() {
    const ed = captionEditor ?? richHandleRef.current?.editor ?? null;
    if (!ed || ed.isDestroyed) return;
    ed.view.dom.focus({ preventScroll: true });
    // Не сбрасываем активное выделение текста (для повторного форматирования, #720).
    if (ed.state.selection.empty) {
      ed.commands.setTextSelection(ed.state.doc.content.size);
    }
  }

  /** Страховка супер-курсора: каретка вернётся в подпись, если фокус ушёл
   *  в никуда (body) — кадром позже (drag-ручка фокус не забирает). */
  function refocusCaption() {
    requestAnimationFrame(() => {
      if (!useAttachSendDialog.getState().scope) return;
      if (renameActiveRef.current) return;
      // Фокус уже в ЛЮБОМ поле ввода (поле имени, подпись) — не отбираем:
      // второй рубеж против гонки, когда флаг ещё не был выставлен.
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest('textarea, input, [contenteditable="true"]')) return;
      focusCaption();
    });
  }

  /** Супер-курсор окна (#144, вердикт 29.09.2026): любой клик вне полей ввода
   *  возвращает мигающую каретку в подпись — как «вечный курсор» чата.
   *  Исключение — правка имени строки (#188, вердикт владельца 04.10):
   *  курсор временно погашен, клики фокус не воруют. */
  function stealCaret(event: React.MouseEvent) {
    if (renameActiveRef.current) return;
    const target = event.target as HTMLElement;
    // Не перехватываем клики по полю ввода, тулбарам форматирования и их поповерам (#720).
    if (
      target.closest(
        'textarea, input, [contenteditable="true"], [role="toolbar"], [data-slot="popover-content"]',
      )
    ) {
      return;
    }
    focusCaption();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        // Пока открыт лайтбокс превью, внешние клики модала (pointerdown
        // мимо контента) не отменяют окно (валидатор #144).
        if (!open && lightbox !== null) return;
        if (!open) cancelAll();
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        /* Дроп файла в ЛЮБОЕ место окна (#716) — обработчики drop-зоны на
           самом контенте диалога, оверлей — его абсолютным ребёнком. */
        {...drop.handlers}
        /* Крестик окна НЕ нужен (вердикт 29.09.2026): отмена — кнопкой
           «Отмена» в футере; крестики остаются ТОЛЬКО на строках вложений. */
        showCloseButton={false}
        /* Клик снаружи НЕ закрывает окно (#148, владелец 29.09: «опасный
           баг — теряются вложения и текст»): случайный мимо-клик не может
           уничтожить работу. Отмена — только намеренная: «Отмена» или Esc;
           референсы Telegram/Битрикс тоже не закрывают окно по заднику. */
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          // Esc в поле имени гасит только правку имени — окно живо (#188):
          // Radix ловит keydown на document (capture) раньше поля, поэтому
          // подавляем ЗАКРЫТИЕ здесь, откат делает само поле.
          if (renameActiveRef.current) event.preventDefault();
          // Esc при открытой панели автокомплита гасит ПАНЕЛЬ, не окно (#239):
          // mentionAutocompleteKeydown съедает клавишу в поле, но Radix
          // слышит её раньше — глушим закрытие и здесь.
          if (mentionOpenRef.current) {
            event.preventDefault();
            richHandleRef.current?.dismissMention();
          }
        }}
        onClick={stealCaret}
        onOpenAutoFocus={(event) => {
          // Супер-курсор окна: набор текста начинается сразу в подписи —
          // каретка В КОНЦЕ уже написанного текста (#241).
          event.preventDefault();
          focusCaption();
        }}
        onBlur={() => {
          // Супер-курсор НЕ ПРОПАДАЕТ: каретка живёт в подписи всё время,
          // пока окно открыто. Ушла в никуда (body) или на НЕ-поле внутри
          // окна (кнопка строки/ручка drag) — возвращаем (тайминг — как в
          // refocusCaption, позже 50-мс окна очистки dnd-kit). Внешний слой
          // (лайтбокс превью) фокусом владеет — не трогаем. Правка имени
          // строки — каретка в поле имени, не воруем (#188).
          if (renameActiveRef.current) return;
          const active = document.activeElement as HTMLElement | null;
          if (active?.closest('textarea, input, [contenteditable="true"]')) return;
          if (active && active !== document.body && !active.closest('[data-slot="dialog-content"]'))
            return;
          refocusCaption();
        }}
      >
        <FileDropOverlay active={drop.active} />
        <DialogHeader>
          <DialogTitle>
            {editMode
              ? ui.chat.editTitle
              : `${ui.chat.attachSelected} ${items.length} ${plural(items.length, [ui.chat.fileOne, ui.chat.fileFew, ui.chat.fileMany])}`}
          </DialogTitle>
        </DialogHeader>
        {/* Цитата ответа над списком файлов (#288, паритет Telegram): тот же
            примитив, что у композера; в окне она индикатор — тело не прыгает
            (лента за модалом не видна), крестик снимает ответ и в окне, и в
            композере (один черновик). В полёте отправки не действует —
            payload уже собран (канон «Отмена»). */}
        {shownReply ? (
          <ComposerBanner
            draft={{ ...EMPTY_DRAFT, reply: shownReply }}
            className="rounded-[10px]"
            onCancel={() => {
              if (!sending) useChatDrafts.getState().cancelReply(scope);
            }}
          />
        ) : null}
        {/* Фиксированные границы зоны списка: габарит окна не прыгает
            (канон nodus-ui §39). */}
        <ul className="flex min-h-14 max-h-[45vh] flex-col gap-1 overflow-x-hidden overflow-y-auto pr-1">
          {items.map((item) => (
            <AttachSendRow
              key={item.localId}
              scope={scope}
              item={item}
              dragging={draggingId === item.localId}
              /* Меню строки — в ОБОИХ режимах (#146): «Переименовать файл»
                 нужен и в окне отправки (имя уходит в attachmentRenames
                 отправки), «Заменить вложение» работает на любом составе. */
              actions
              onRenameMode={handleRenameMode}
              onReplace={() => {
                // «Заменить вложение» (#188): выбор файла подменяет цель
                // скрытого инпута окна (обычное «Добавить» не трогаем).
                setReplaceTarget(item.localId);
                fileRef.current?.click();
              }}
              onDragStart={() => {
                draggingRef.current = item.localId;
                setDraggingId(item.localId);
              }}
              onDragMove={handleDragMove}
              onDragEnd={() => {
                draggingRef.current = null;
                setDraggingId(null);
              }}
              onPreview={
                hasAttachPreview(item) ? () => setLightbox(previewIndex(item.localId)) : undefined
              }
            />
          ))}
        </ul>
        {/* Визуальная подпись с форматированием и @упоминаниями (#720, ADR-0063):
            чистое поле ввода без лишних кнопок внутри рамки; плавающая панель
            всплывает на выделении, а кнопка Aa живёт в футере рядом с «Добавить». */}
        <div className="relative flex min-w-0 flex-col rounded-lg border border-input bg-transparent">
          {toolbarOpen && captionEditor ? (
            <RichTextToolbar
              editor={captionEditor}
              profile="chat"
              className="rounded-t-lg border-b border-border/60 bg-transparent px-1.5 py-1"
            />
          ) : null}
          <RichChatField
            focusId={scope}
            conversationId={scopeConversationOf(scope)}
            value={caption}
            onChange={(md) => setCaption(md)}
            onSubmit={() => void send()}
            onPasteFiles={(files) => addFiles(scope, files)}
            placeholder={ui.chat.attachCaption}
            registerHandle={(h) => {
              richHandleRef.current = h;
            }}
            onEditorReady={setCaptionEditor}
            onMentionOpenChange={(open) => {
              mentionOpenRef.current = open;
            }}
            registerFocusOwner={false}
            showBubbleMenu={!toolbarOpen}
            className="min-h-14"
          />
        </div>
        {limit.counter ? (
          <p className={limit.over ? 'text-xs text-danger' : 'text-xs text-muted-foreground'}>
            {limit.counter}
          </p>
        ) : null}
        <DialogFooter>
          <div className="flex items-center gap-1 sm:mr-auto">
            <Button type="button" variant="ghost" onClick={() => fileRef.current?.click()}>
              <Paperclip />
              {ui.common.add}
            </Button>
            <ComposerFormatToggleButton
              open={toolbarOpen}
              onToggle={() => setToolbarOpen((v) => !v)}
              align=""
            />
            {editMode && scopeEditNotifyAllowed(scope) ? (
              <ComposerEditNotifyButton draftKey={scope} disabled={sending} />
            ) : null}
          </div>
          <Button type="button" variant="ghost" onClick={cancelAll}>
            {ui.common.cancel}
          </Button>
          <Button type="button" onClick={() => void send()} disabled={!canSend} title={sendHint}>
            {editMode ? ui.common.save : ui.chat.attachSend}
          </Button>
        </DialogFooter>
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            if (scope && event.target.files) {
              // Замена (#188): один файл на место строки-цели; иначе —
              // обычное добавление («Добавить», дроп, Ctrl+V).
              const files = Array.from(event.target.files);
              if (replaceTarget !== null) {
                const [file] = files;
                if (file) replaceFile(scope, replaceTarget, file);
                setReplaceTarget(null);
              } else {
                addFiles(scope, files);
              }
            }
            event.target.value = '';
          }}
        />
      </DialogContent>
      {/* Просмотр картинки поверх окна (вердикт 29.09.2026): закрыл лайтбокс —
          вернулся В окно отправки продолжать (каретка — в подписи). */}
      {lightbox !== null ? (
        <ImageLightbox
          images={previewImages}
          index={lightbox}
          onIndex={setLightbox}
          onClose={() => {
            setLightbox(null);
            focusCaption();
          }}
        />
      ) : null}
    </Dialog>
  );
}
