import { Paperclip } from 'lucide-react';
import type { Editor } from '@tiptap/react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../lib/use-mobile.js';
import { usePopupAvoidZone } from '../desktop/popup-avoid-zone.js';
import { RichTextToolbar } from '../rich-text/rich-text-toolbar.js';
import { ComposerFormatToggleButton, useChatToolbarOpen } from './chat-composer-format-toggle.js';
import { addFiles } from './composer-files.js';
import { RichChatField, type RichChatFieldHandle } from './rich-chat-field.js';

import { useComposerInputActions, useGrown } from './composer-input-utils.js';
import { useSelectionPhase } from './selection-phase.js';
import { EMPTY_DRAFT, useChatDrafts } from './chat-drafts.js';
import { useResolvedComposerProjectId } from './entity-mentions-api.js';
import { ComposerEditNotifyButton } from './composer-edit-notify.js';
import { ComposerUrgentButton } from './composer-urgent.js';
import { useComposerSendError } from './composer-errors.js';
import { ComposerBanner } from './composer-banner.js';
import { ComposerClipMenu } from './composer-clip-menu.js';
import { ComposerMediaSlot, ComposerSendButton } from './composer-send-button.js';
import { ComposerStatusLine } from './composer-status-line.js';
import { ComposerTextField } from './composer-text-field.js';
import { MentionInviteBanner } from './mention-invite-banner.js';
import { flushDraftSync } from './draft-sync.js';
import { ForwardBanner } from './forward-banner.js';
import { useForwardPending } from './forward-pending.js';
import { useJumpStore } from './jump-store.js';
import { invalidateConversationLists } from './conversation-list-invalidation.js';
import { SelectionToolbar } from './selection-island.js';
import { StickerSuggestPanel, useStickerSuggest } from './composer-sticker-suggest-panel.js';
import { useComposerMentions } from './composer-mention-autocomplete.js';
import { toWireText } from './composer-mention-registry.js';
import { composerKeyDown } from './composer-keydown.js';
import type { MentionHit } from './composer-mention-overlay.js';
import { registerScopeConversation } from './scope-conversations.js';
import type { ComposerSubmit } from './composer-submit.js';
import type { ComposerSelection } from './selection-island.js';
import { useComposerFocus } from './use-composer-focus.js';
import { useComposerSubmit, useRequestScrollEnd } from './use-composer-submit.js';
import { useComposerVoiceUi, type ComposerVoiceTranscribe } from './use-composer-voice-ui.js';
import { ComposerVoiceBar, resolveComposerVoiceBarMode } from './voice/composer-voice-bar.js';

/**
 * Композер сообщений (единый для чатов, каналов, тредов и обсуждений; файл
 * >300 строк — сборка ВСЕХ режимов композера по вердиктам 14–24.09, детали
 * вынесены: клип-меню `composer-clip-menu.tsx`, тулбар селекта
 * `selection-island.tsx`, бары `composer-banner.tsx`/`forward-banner.tsx`,
 * сабмит `use-composer-submit.ts`, «вечный курсор» `use-composer-focus.ts`,
 * поле с упоминаниями `composer-text-field.tsx`, строка статуса
 * `composer-status-line.tsx`, кнопка отправки/мика `composer-send-button.tsx`).
 * «Островок» ввода (rounded-2xl bg-card, тень-ступень) парит над обоями
 * ленты (полоса прозрачная, ADR-0040) БЕЗ внешнего контура и разделителя (вердикт 24.09: модель
 * Bitrix24/Telegram — владелец: «бары режимов не должны растягивать кнопку
 * отправки»). Строки островка: бар ответа/правки, бар пересылки, трей
 * вложений, строка ввода (скрепка слева, поле, смайл и мик/отправка справа).
 * Отправка — ghost-кнопка с чистым гексагоном `SendHexIcon` БЕЗ заливки, в
 * семье смайл/мик (тон темнее), видна ТОЛЬКО при тексте/вложениях/баре
 * пересылки (пусто — микрофон-заглушка, модель Telegram: ввод голоса и
 * текста взаимоисключащи), в правке — галка; габарит один с миком (size-8 —
 * переключение не двигает строку). Enter — отправить, Shift/Ctrl+Enter —
 * перенос (вердикт 14.09.2026). Контур поля при фокусе НЕ подсвечивается.
 *
 * Линия A (#87): состояние — в drafts-сторе per focusId (черновик переживает
 * смену беседы + индикатор в списке); вставка файлов Ctrl+V; бары ответа-
 * цитаты и правки (взаимоисключающие, Esc-каскад — канон Discord: сначала
 * режимы композера, слайдер не закрываем); ↑ на пустом поле — правка
 * последнего своего (официальный шорткат Telegram). Пересылка: бар получателя
 * (forward-pending) — комментарий полем, отправка шлёт блок + комментарий
 * (модель Bitrix24). Селект ленты: островок сужается в узкий батч-островок и
 * расширяется обратно СИММЕТРИЧНО от центра (фазы normal/sel/exit: mx-auto
 * держится весь exit, тулбар живёт внутри до конца расширения — без пустой
 * фазы и развёртки «слева направо», баг-вердикт раунда 4).
 */
export function ChatComposer({
  placeholder,
  focusId,
  conversationId,
  projectId,
  typingThreadRootId = null,
  onSubmit,
  attachmentsEnabled: attachmentsEnabledProp = false,
  /** Стикеры (#143): хосты на чужом API (обсуждение задачи — tasks) их не
   *  поддерживают; по умолчанию включены вместе с чат-конвейером. */
  stickersEnabled = true,
  onEditLast,
  selection = null,
  disabledPlaceholder = null,
  /** Молния «Важное» (#177): false — кнопки нет (Заметки — чат с собой). */
  urgentEnabled = true,
  pollEnabled = true,
  emojiPicker = true,
  formattingEnabled = true,
  alwaysShowSend = false,
  voiceTranscribe,
  running = false,
  onStop,
  stopLabel,
  leadingControl = null,
  notice = null,
  className,
}: {
  placeholder: string;
  /** Владелец «вечного курсора» (composer-focus) И ключ черновика (scope). */
  focusId: string;
  /** Беседа — для прыжка по клику на бар ответа. */
  conversationId?: string;
  /** Текущий проект контекста — для приоритета в `++`/`@@` и окне «Ссылка» (#1395). */
  projectId?: string;
  /** Печать В ТРЕДЕ (раунд 3): индикатор — шапка окна треда, не список бесед. */
  typingThreadRootId?: string | null;
  onSubmit: (submit: ComposerSubmit) => void;
  /** Полный режим (мессенджер): скрепка-меню, вставка файлов, ↑-правка. */
  attachmentsEnabled?: boolean;
  /** Стикеры вкладки пикера (#143): false — вкладка недоступна (task-хост). */
  stickersEnabled?: boolean;
  /** ↑ на пустом поле: хост открывает правку последнего своего сообщения. */
  onEditLast?: () => void;
  /** Активный мультивыбор ленты: островок сужается до батч-команд. */
  selection?: ComposerSelection | null;
  /** Гейт прав (каналы без post): строка-заглушка ВНУТРИ островка (#130
   *  изоморфизм + #132 р.8): выход из селекта морфится в заглушку той же
   *  анимацией (288px→100%), а не мгновенной подменой компонента. */
  disabledPlaceholder?: string | null;
  /** Молния «Важное» (#177): false — кнопки нет (Заметки). */
  urgentEnabled?: boolean;
  /** Пункт «Опрос» в скрепке (#1121): false — личные переписки (1:1, включая
   *  Заметки), треды и хосты без опросов (#1793). */
  pollEnabled?: boolean;
  /** Пикер эмодзи/стикеров: false — в его слоте микрофон. */
  emojiPicker?: boolean;
  /** Визуальное форматирование Tiptap v3 + кнопка Aa (#720, ADR-0063):
   *  true во всех чатах и каналах, false — в ИИ-ассистенте. */
  formattingEnabled?: boolean;
  /** Отправка видна всегда, даже на пустом поле. */
  alwaysShowSend?: boolean;
  /** Голосовой ввод с распознаванием (#1300): аудио → текст в поле вместо
   *  голосового вложения. Пока не задан — работает прежняя запись-вложение. */
  voiceTranscribe?: ComposerVoiceTranscribe;
  /** Активный прогон хоста: слот отправки — «Остановить». */
  running?: boolean;
  onStop?: () => void;
  /** Подпись «Остановить» из i18n хоста. */
  stopLabel?: string;
  /** Дополнительный контрол в слоте скрепки (хосты без вложений: ассистент —
   *  переключатель «Без подтверждений»). */
  leadingControl?: ReactNode;
  /** Строка-пометка режима внутри островка (ассистент: «без подтверждений»). */
  notice?: ReactNode;
  className?: string;
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const islandRef = useRef<HTMLSpanElement>(null);
  // Сообщаем десктоп-оболочке геометрию видимого островка, чтобы попапы
  // плавно поднимались над полем ввода и не перекрывали его (#1502).
  usePopupAvoidZone(islandRef);
  const richHandleRef = useRef<RichChatFieldHandle | null>(null);
  const richDomRef = useRef<HTMLElement | null>(null);
  const [richEditor, setRichEditor] = useState<Editor | null>(null);
  const [richGrown, setRichGrown] = useState(false);
  const [richPlainCaret, setRichPlainCaret] = useState({ plain: '', caret: 0 });
  const [toolbarOpen, toggleToolbar] = useChatToolbarOpen();

  // Хост-разрешение на вложения (панельные исключения передают false);
  // файловое хранилище (#57) сняло гейт живого режима — скрепка работает
  // и на моках, и вживую.
  const attachmentsEnabled = attachmentsEnabledProp;

  const queryClient = useQueryClient();
  const resolvedProjectId = useResolvedComposerProjectId(projectId, conversationId);
  const draft = useChatDrafts((s) => s.drafts[focusId] ?? EMPTY_DRAFT);
  const setText = useChatDrafts((s) => s.setText);
  const setRichText = useChatDrafts((s) => s.setRichText);
  const pending = useForwardPending((s) => s.pendings[focusId] ?? null);
  const sel = selection && selection.count > 0 ? selection : null;
  const text = draft.text;
  const textareaGrown = useGrown(inputRef);
  const grown = formattingEnabled ? richGrown : textareaGrown;

  // @упоминания (#176): каретка + запрос — useComposerMentions; клик по чипу
  // поля — поповер правки (composer-mention-overlay).
  const [editToken, setEditToken] = useState<MentionHit | null>(null);
  const mentions = useComposerMentions({
    conversationId,
    threadRootId: typingThreadRootId,
    enabled: !formattingEnabled,
    text,
    inputRef,
    insertMention: (atStart, atEnd, id, label) =>
      useChatDrafts.getState().insertMention(focusId, atStart, atEnd, id, label),
  });
  // Реестр чипов черновика (#228): в поле ВИДИМЫЙ текст, каретка нативная.
  const draftMentions = draft.mentions ?? [];

  // Карта scope→беседа и признака не-Заметок для окна вложений (#239, #1624):
  // автокомплит подписи и колокольчик правки окна читают её синхронно.
  useEffect(() => {
    registerScopeConversation(focusId, conversationId, urgentEnabled);
  }, [focusId, conversationId, urgentEnabled]);

  // Морфология островка (селект) — хук selection-phase.ts (I5, #177).
  const { selPhase, toolbarSel } = useSelectionPhase(sel);

  // Стикеры недоступны в режиме селекта/пересылки и без права поста (#143).
  const stickersDisabled =
    !stickersEnabled || selPhase !== 'normal' || disabledPlaceholder !== null || pending !== null;

  // Наружное зеркало open пикера (#294): пока поповер смайла открыт, плашка
  // стикеров-подсказок скрыта (его портал z-70 перекрыл бы её).
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);
  // Счётчик отправок для тактильного импульса иконки кнопки отправки (#1525).
  const [sendPulseNonce, setSendPulseNonce] = useState(0);

  const requestScrollEnd = useRequestScrollEnd(focusId);

  // Ввод-действия (эмодзи/стикер/paste) — хук composer-input-utils.ts
  // (раньше плашки подсказок: её выбор уходит через pickSticker).
  const { insertEmoji, insertNewline, pickSticker, onPaste } = useComposerInputActions({
    focusId,
    conversationId,
    typingThreadRootId,
    text,
    inputRef,
    attachmentsEnabled,
    setText,
    onSubmit,
    requestScrollEnd,
    syncCaret: mentions.syncCaret,
  });

  // Плашка стикеров-подсказок при вводе соло-эмодзи (#294): детект по
  // тексту+каретке; скрыта, когда стикеры недоступны, идёт правка
  // (стикер в правке — бессмыслица) или открыт медиа-пикер.
  const suggest = useStickerSuggest({
    text: formattingEnabled ? richPlainCaret.plain : text,
    caret: formattingEnabled ? richPlainCaret.caret : mentions.caret,
    suppressed: stickersDisabled || draft.edit !== null || mediaPickerOpen,
    focusId,
    setText,
    submitSticker: pickSticker,
  });

  const handleEmojiPick = useCallback(
    (emoji: string) => {
      if (formattingEnabled && richHandleRef.current) {
        richHandleRef.current.insertText(emoji);
        return;
      }
      insertEmoji(emoji);
    },
    [formattingEnabled, insertEmoji],
  );

  const handleRichPasteFiles = useCallback(
    (files: File[]) => {
      if (!attachmentsEnabled) return;
      addFiles(focusId, files);
    },
    [attachmentsEnabled, focusId],
  );

  // «Вечный курсор» (реф-колбэк поля, каретка в конец черновика) —
  // use-composer-focus.ts.
  const { registerInput, onInputFocus } = useComposerFocus({
    focusId,
    inputRef,
    syncCaret: mentions.syncCaret,
  });

  // Черновик — ТОЛЬКО на уходе из беседы (вердикт владельца 25.09:
  // «онлайн-трансляция набранного текста не нужна»): во время набора сервер
  // молчит (метки/подъёма в списке во время набора нет); PUT — при
  // переключении беседы/размонтировании и при скрытии вкладки/закрытии
  // страницы (слушатели ухода ставятся при инициализации draft-sync). Режим
  // правки черновик не пишет вовсе. Флуш ПРЕДЫДУЩЕЙ беседы: React вызывает
  // ПРЕДЫДУЩИЙ cleanup и при смене focusId (композер переиспользуется при
  // переключении бесед внутри мессенджера), и при размонтировании — оба
  // случая = «ушёл из беседы». Инвалидация списка — ТОЛЬКО после завершения
  // PUT: одновременный refetch обгонял PUT и приходил без метки (дефект
  // приёмки 25.09 «метка появляется только при выходе из модуля»).
  useEffect(() => {
    return () => {
      void flushDraftSync(focusId).then((sent) => {
        if (sent) void invalidateConversationLists(queryClient);
      });
    };
  }, [focusId, queryClient]);

  // Инлайн-ошибка 409 политики важных (#177): стоит рядом с молнией до
  // следующей попытки отправки (гасится в onMutate мутации).
  const sendError = useComposerSendError(focusId);
  const { limit, sendVisible, canSubmit, submit } = useComposerSubmit({
    focusId,
    draft,
    draftMentions,
    pending,
    onSubmit,
    requestScrollEnd,
    richText: formattingEnabled,
  });
  const { voice, voiceAllowed } = useComposerVoiceUi({
    focusId,
    onSubmit,
    requestScrollEnd,
    attachmentsEnabled,
    voiceTranscribe,
    formattingEnabled,
    inputRef,
    richHandleRef,
    syncCaret: mentions.syncCaret,
  });

  function triggerSubmit() {
    if (voice.hasDraft) {
      if (limit.over) return;
      setSendPulseNonce((n) => n + 1);
      void voice.sendVoice();
      return;
    }
    if (canSubmit && !draft.edit) setSendPulseNonce((n) => n + 1);
    submit();
  }

  function onSubmitForm(event: FormEvent) {
    event.preventDefault();
    triggerSubmit();
  }

  // Клавиатура поля — composer-keydown.ts (I5-сплит): атомарные клавиши
  // чипа, автокомплит, отправка, Esc-каскад режимов, ↑-правка последнего.
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) =>
    composerKeyDown(event, {
      focusId,
      text,
      mentions: draftMentions,
      removeMention: (index) => useChatDrafts.getState().removeMention(focusId, index),
      autocomplete: {
        open: mentions.open,
        count: mentions.autocomplete.candidates.length,
        active: mentions.autocomplete.active,
        setActive: mentions.autocomplete.setActive,
        pick: mentions.pick,
        dismiss: mentions.dismiss,
      },
      stickerSuggest: {
        open: suggest.open,
        count: suggest.matches.length,
        active: suggest.active,
        setActive: suggest.setActive,
        pick: suggest.pick,
        dismiss: suggest.dismiss,
      },
      submit: triggerSubmit,
      insertNewline,
      pendingForward: pending !== null,
      hasReply: draft.reply !== null,
      hasEdit: draft.edit !== null,
      onEditLast,
    });

  const isMobile = useIsMobile();
  const align = grown ? 'self-end' : 'self-center';
  // Все голосовые состояния (#1301) — ОДНА строка высотой с поле ввода.
  const voiceBarMode = resolveComposerVoiceBarMode(voice);
  // На телефоне стандартный плейсхолдер сокращается до «Сообщение» (без троеточия), чтобы
  // на 360px/390px всегда помещаться в 1 строку по вертикальному центру кнопок (#1283).
  const effectivePlaceholder =
    isMobile && placeholder === ui.chat.newMessage
      ? ui.mobile.chat.composerPlaceholder
      : placeholder;

  return (
    <form
      onSubmit={onSubmitForm} // pt-1.5 (7.5px @1.25): зазор метка «Просмотрено»→остров = 1.5× зазора
      // пузырь→метка (вердикт владельца раунда 4). Меньше нельзя: этот паддинг —
      // ЕДИНСТВЕННАЯ полоса под низом ленты (метка = нижняя граница прокрутки,
      // gotchas «Фронтенд»); больше — метка «висит» по вердикту владельца.
      data-mobile-keyboard-safe=""
      className={cn(
        'shrink-0 px-3 pt-1.5 pb-[max(env(safe-area-inset-bottom,0px),8px)] md:pb-2',
        className,
      )}
    >
      {/* Островок ввода: ступень тона + тень вместо контура (вердикт 24.09) —
          бары режимов и трей вложений растут ВНУТРИ, строка ввода остаётся
          одной строкой фиксированной высоты. */}
      <span
        ref={islandRef}
        className={cn(
          // relative — якорь панели стикеров-подсказок (#294): панель во всю
          // ширину островка, выезжает из-под его верхней кромки.
          'relative rounded-2xl bg-card shadow-sm transition-all duration-200',
          selPhase === 'sel'
            ? 'mx-auto flex w-[min(18rem,calc(100vw-1.5rem))] items-center gap-0.5 px-2 py-1.5 md:w-72'
            : selPhase === 'exit'
              ? 'mx-auto flex w-full items-center gap-0.5 px-2 py-1.5'
              : 'flex w-full px-2 py-1.5',
        )}
      >
        {/* Панель стикеров-подсказок (#294): перекрывает ленту над островком,
            ничего в ней не двигая; с плашкой баннеров/строки ввода не
            пересекается — anchored к островку целиком. */}
        {suggest.open ? (
          <StickerSuggestPanel
            matches={suggest.matches}
            active={suggest.active}
            onPick={suggest.pick}
          />
        ) : null}
        {selPhase !== 'normal' && toolbarSel ? (
          // Р.9–10: тулбар ПРОЯВЛЯЕТСЯ при сужении (composer-reveal) и
          // РАСТВОРЯЕТСЯ на старте расширения (composer-hide в фазе exit,
          // frozen) — счётчик не висит слева у расширяющейся области.
          <span
            className={cn(
              'flex w-full items-center gap-0.5',
              selPhase === 'exit' ? 'composer-hide' : 'composer-reveal',
            )}
          >
            <SelectionToolbar
              sel={toolbarSel}
              frozen={selPhase === 'exit'}
              conversationId={conversationId}
            />
          </span>
        ) : disabledPlaceholder !== null ? (
          // Гейт прав (р.8): заглушка живёт ВНУТРИ островка — морф селекта
          // (288px→100%) доезжает до неё той же анимацией; геометрия строки
          // изоморфна вводу (#130): min-h-8 px-1.5 py-1.5 text-sm.
          <span className="composer-reveal min-h-8 w-full px-1.5 py-1.5 text-sm text-muted-foreground">
            {disabledPlaceholder}
          </span>
        ) : (
          // Р.9: разворот полного контента после морфа — контент монтируется
          // прозрачным и проявляется (composer-reveal), а не вспыхивает
          // скачком на финальной ширине островка.
          <span className="composer-reveal flex w-full flex-col gap-1">
            {notice}
            {draft.reply || draft.edit ? (
              <ComposerBanner
                draft={draft}
                onCancel={() => {
                  const store = useChatDrafts.getState();
                  if (draft.edit) store.cancelEdit(focusId);
                  else store.cancelReply(focusId);
                }}
                onJump={
                  draft.reply && conversationId
                    ? () =>
                        useJumpStore
                          .getState()
                          .request(
                            conversationId,
                            draft.reply?.messageId ?? '',
                            draft.reply?.inThread,
                          )
                    : undefined
                }
              />
            ) : null}
            {pending ? (
              <ForwardBanner
                pending={pending}
                onCancel={() => useForwardPending.getState().clear(focusId)}
              />
            ) : null}
            {/* Превалидация лимита текста: счётчик у черты 16000,
                при превышении — понятное сообщение; отправка заблокирована,
                текст остаётся в поле/черновике (серверный 422 не наступает).
                Рядом — инлайн-ошибка 409 политики важных (#177). */}
            <ComposerStatusLine limit={limit} sendError={sendError} />
            <MentionInviteBanner scope={focusId} conversationId={conversationId} />
            {!isMobile && formattingEnabled && toolbarOpen && voiceBarMode === 'input' ? (
              <RichTextToolbar editor={richEditor} profile="chat" />
            ) : null}
            {voiceBarMode !== 'input' ? (
              <ComposerVoiceBar voice={voice} />
            ) : (
              <span data-composer-row="" className="flex items-end gap-0.5">
                {leadingControl ? (
                  leadingControl
                ) : attachmentsEnabled || formattingEnabled ? (
                  <ComposerClipMenu
                    draftKey={focusId}
                    islandRef={islandRef}
                    align={align}
                    disabled={pending !== null}
                    conversationId={conversationId}
                    projectId={resolvedProjectId}
                    attachmentsEnabled={attachmentsEnabled}
                    linkEnabled={formattingEnabled}
                    pollEnabled={
                      pollEnabled && typingThreadRootId === null && conversationId !== undefined
                    }
                  />
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={cn('shrink-0 text-muted-foreground', align)}
                    // Хост запретил вложения и ссылки: скрепка на месте, но выключена.
                    aria-label={ui.chat.attachFile}
                    title={ui.chat.attachFile}
                    disabled
                  >
                    <Paperclip strokeWidth={1.75} />
                  </Button>
                )}
                {/* Фокус на входе в чат — ЧЕРЕЗ registerComposer (реф-колбэк
                  textarea): el.focus({preventScroll:true}). БЕЗ autoFocus-
                  атрибута (#132 р.11): НАТИВНЫЙ автофокус скроллит ВСЕХ
                  предков без preventScroll — при открытии окна трэда композер
                  монтируется за правым краем overflow-hidden рамки, браузер
                  сдвигал её контент на ~7px влево и обратно (jitter-лог
                  владельца: все дети рамки -7px, ширины на месте) — «весь
                  контент карточки дёргается». rows=1 + field-sizing: рост до
                  45vh, дальше скролл внутри поля (вердикт 15.09.2026).
                  @упоминания (#176/#228): в поле ВИДИМЫЙ текст (имена
                  без разметки), зеркальный оверлей композера рисует его
                  метрически 1:1 с подчёркиванием чипов. Каретка НАТИВНАЯ
                  (caret-foreground) — стоит там, где ввод; клики по
                  подчёркнутому имени открывают поповер правки. */}
                {formattingEnabled ? (
                  <RichChatField
                    focusId={focusId}
                    conversationId={conversationId}
                    projectId={resolvedProjectId}
                    typingThreadRootId={typingThreadRootId}
                    value={draftMentions.length > 0 ? toWireText(text, draftMentions) : text}
                    onChange={(md, plain, caret) => {
                      setRichText(focusId, md);
                      setRichPlainCaret({ plain, caret });
                    }}
                    onExternalChange={(plain, caret) => setRichPlainCaret({ plain, caret })}
                    onSubmit={triggerSubmit}
                    onPasteFiles={handleRichPasteFiles}
                    onEditLast={onEditLast}
                    hasReply={draft.reply !== null}
                    hasEdit={draft.edit !== null}
                    pendingForward={pending !== null}
                    placeholder={effectivePlaceholder}
                    showBubbleMenu={!toolbarOpen}
                    registerHandle={(h) => {
                      richHandleRef.current = h;
                    }}
                    onEditorReady={(ed) => {
                      setRichEditor(ed);
                      richDomRef.current = ed?.view.dom ?? null;
                    }}
                    onGrownChange={setRichGrown}
                    stickerSuggest={{
                      open: suggest.open,
                      count: suggest.matches.length,
                      active: suggest.active,
                      setActive: suggest.setActive,
                      pick: suggest.pick,
                      dismiss: suggest.dismiss,
                    }}
                  />
                ) : (
                  <ComposerTextField
                    focusId={focusId}
                    conversationId={conversationId}
                    typingThreadRootId={typingThreadRootId}
                    text={text}
                    draftMentions={draftMentions}
                    mentions={mentions}
                    inputRef={inputRef}
                    registerInput={registerInput}
                    editToken={editToken}
                    onEditToken={setEditToken}
                    onInputFocus={onInputFocus}
                    onKeyDown={onKeyDown}
                    onPaste={onPaste}
                    placeholder={effectivePlaceholder}
                  />
                )}
                {!isMobile && formattingEnabled && disabledPlaceholder === null ? (
                  <ComposerFormatToggleButton
                    open={toolbarOpen}
                    onToggle={toggleToolbar}
                    align={align}
                  />
                ) : null}
                {/* Молния «Важное» (#177) в обычном режиме или колокольчик
                  «Уведомить прочитавших» (#1624) в режиме правки — в одном
                  слоте без скачка ширины; в Заметках (urgentEnabled=false)
                  обе кнопки скрыты. */}
                {urgentEnabled && disabledPlaceholder === null ? (
                  draft.edit !== null ? (
                    <ComposerEditNotifyButton
                      draftKey={focusId}
                      align={align}
                      disabled={pending !== null || selPhase !== 'normal'}
                    />
                  ) : (
                    <ComposerUrgentButton
                      draftKey={focusId}
                      align={align}
                      disabled={pending !== null || selPhase !== 'normal'}
                    />
                  )
                ) : null}
                {/* Медиа-пикер (#130 → #143) или кнопка голоса (#1172). */}
                <ComposerMediaSlot
                  emojiPicker={emojiPicker}
                  align={align}
                  onPickEmoji={handleEmojiPick}
                  onPickSticker={pickSticker}
                  finalFocusRef={formattingEnabled ? richDomRef : inputRef}
                  stickersDisabled={stickersDisabled}
                  onOpenChange={setMediaPickerOpen}
                  voiceAllowed={voiceAllowed}
                  voiceHold={voice.hold}
                  onStartVoice={() => void voice.start()}
                />
                <ComposerSendButton
                  sendVisible={sendVisible || (voice.hasDraft && !limit.over)}
                  editing={draft.edit !== null}
                  align={align}
                  running={running}
                  onStop={onStop}
                  stopLabel={stopLabel}
                  alwaysVisible={alwaysShowSend}
                  voiceEnabled={voiceAllowed}
                  voiceUploading={voice.isUploading}
                  voiceHold={voice.hold}
                  onStartVoice={() => void voice.start()}
                  sendPulseNonce={sendPulseNonce}
                />
              </span>
            )}
          </span>
        )}
      </span>
    </form>
  );
}
