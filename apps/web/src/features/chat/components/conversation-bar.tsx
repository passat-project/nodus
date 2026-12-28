import { ArrowLeft, Camera } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { cn } from '@nodus/ui/lib/utils';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { avatarIssueMessage, validateAvatarFile } from '../../../shared/chat/avatar-upload.js';
import { openEmployeeCardFromChat } from '../../../shared/chat/employee-card-nav.js';
import { AbsenceStatusOr } from '../../../shared/absences/absence-badge.js';
import { buildSubtitle, findPeer } from '../../../shared/chat/conversation-subtitle.js';
import { buildTypingLabel } from '../../../shared/chat/typing-label.js';
import {
  canAddMembers,
  canChangeInfo,
  conversationAvatarUrl,
  conversationTitle,
  isNotesConversation,
  isRenamableConversation,
} from '../../../shared/chat/conversations.js';
import {
  useRemoveConversationAvatar,
  useRenameConversation,
  useSetConversationAvatar,
} from '../../../shared/chat/manage-api.js';
import { PresenceDot } from '../../../shared/socket/presence-dot.js';
import { ConversationBarActions, conversationLinkedCard } from './conversation-bar-actions.js';
import { usePresenceStatus } from '../../../shared/socket/presence-store.js';
import { useTypingStore } from '../../../shared/socket/typing-store.js';
import { CompanyChatGlyph } from '../../../shared/ui/company-chat-glyph.js';
import { NotesGlyph } from '../../../shared/ui/notes-glyph.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';

/**
 * Бар беседы: аватар/закладка, название, подпись, «Открыть задачу», тоггл
 * панели беседы СПРАВА (канон кнопки «О задаче»). Живёт в колонке ленты
 * хоста: при открытии окна треда сжимается вместе с лентой — тоггл стоит
 * на правом краю ЛЕНТЫ (вердикт владельца 15.09.2026); при открытии панели
 * уезжает влево по закону панели.
 *
 * #186: аватар кликабелен при праве changeInfo (загрузка/смена, ПКМ — убрать),
 * название переименовывается кликом (inline, Enter/Esc), подпись групп/каналов —
 * кнопка «N участников» (панель участников), слева от тоггла — добавление
 * участников (право addMembers).
 *
 * #972, #1618: в личном чате (кроме «Избранного») шапка «аватар + имя + статус» —
 * единый переход в карточку собеседника; стартовая вкладка карточки — «Задачи»
 * (профиль не дублирует диалог, из которого пришли; из групповых чатов и каналов
 * переход по аватару открывает сразу «Чат»).
 *
 * Подпись живая (realtime #104): «печатает…» перекрывает типовой подзаголовок;
 * в direct статус собеседника — из WS presence (до этого — статичная строка).
 */
export function ConversationBar({
  conversation,
  panelOpen,
  onPanelToggle,
  onOpenSearch,
  onOpenThreads,
  threadsActive = false,
  onOpenMembers,
  onAddMembers,
  onBackToList,
}: {
  conversation: ConversationListItem;
  panelOpen: boolean;
  onPanelToggle: () => void;
  /** Лупа: раскрыть правую панель в режиме поиска (модель Битрикс24). */
  onOpenSearch: () => void;
  /** Кнопка «Обсуждения» в шапке канала (#1955): список тредов по свежести. */
  onOpenThreads?: () => void;
  threadsActive?: boolean;
  onOpenMembers: () => void;
  onAddMembers: () => void;
  /** Мобильный возврат из открытой беседы к списку бесед (#1283). */
  onBackToList?: () => void;
}) {
  const isMobile = useIsMobile();
  const meId = useAuthStore((s) => s.user?.id);
  const openCard = useOpenCard();
  const typing = useTypingStore((s) => s.entries[conversation.id]);
  const peer = conversation.type === 'direct' ? findPeer(conversation, meId) : null;
  const peerStatus = usePresenceStatus(peer?.id);

  const title = conversationTitle(conversation, meId);
  const canEditInfo = canChangeInfo(conversation) && isRenamableConversation(conversation);
  const showMembersControls =
    conversation.type === 'group' ||
    (conversation.type === 'project_channel' && conversation.project === null);

  const setAvatar = useSetConversationAvatar();
  const removeAvatar = useRemoveConversationAvatar(conversation.id);
  const rename = useRenameConversation();
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  function onAvatarPicked(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const issue = validateAvatarFile(file);
    if (issue) return void toast.error(avatarIssueMessage(issue));
    setAvatar.mutate({ conversationId: conversation.id, file });
  }

  function startEditing() {
    setTitleDraft(conversation.title ?? '');
    setEditingTitle(true);
  }

  function commitTitle() {
    const next = titleDraft.trim();
    setEditingTitle(false);
    if (next && next !== conversation.title) rename.mutate({ id: conversation.id, title: next });
  }

  const typingLabel = buildTypingLabel(typing, { conversation, meId });
  const isFavorites = isNotesConversation(conversation, meId);
  // Личный чат (кроме «Избранного»): шапка «аватар + имя + статус» — один
  // переход в карточку собеседника (#972, #1618), стартовая вкладка — «Задачи».
  // Группы/каналы не входят: там аватар и название редактируются, а профиля
  // одного человека нет; «Заметки» — чат с собой, собеседника тоже нет.
  const peerLink = conversation.type === 'direct' && !isFavorites ? peer : null;
  const openPeerCard = (e: React.MouseEvent<HTMLButtonElement>) =>
    peerLink &&
    openEmployeeCardFromChat(peerLink.id, e.currentTarget.getBoundingClientRect(), 'tasks');
  // Кнопка сущности беседы — ВЗАИМОИСКЛЮЧАЮЩЕ: чат задачи → «Открыть задачу»,
  // канал проекта → «Открыть проект» (#753), чат письма → «Открыть письмо»
  // (#754). Беседа без привязки (старые данные/моки) — без кнопки: мёртвых
  // кнопок нет.
  const linkedCard = conversationLinkedCard(conversation);

  const avatarNode = isFavorites ? (
    <NotesGlyph className="size-9 shrink-0" />
  ) : conversation.systemKey && !conversation.avatarUrl ? (
    <CompanyChatGlyph systemKey={conversation.systemKey} className="size-9 shrink-0" />
  ) : canEditInfo ? (
    // Аватар беседы при праве changeInfo: клик — выбор файла (загрузка/
    // смена), ПКМ — меню с заменой и удалением (канон контекстных меню).
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title={conversation.avatarUrl ? ui.common.avatarChange : ui.common.avatarUpload}
          aria-label={conversation.avatarUrl ? ui.common.avatarChange : ui.common.avatarUpload}
          className="group relative size-9 shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-port"
        >
          <PersonAvatar
            name={title}
            avatarUrl={conversationAvatarUrl(conversation, meId)}
            decorative
            className="size-full"
          />
          <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
            <Camera className="size-4" strokeWidth={1.75} aria-hidden />
          </span>
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => fileInputRef.current?.click()}>
          {conversation.avatarUrl ? ui.common.avatarChange : ui.common.avatarUpload}
        </ContextMenuItem>
        {conversation.avatarUrl ? (
          <ContextMenuItem variant="destructive" onClick={() => removeAvatar.mutate()}>
            {ui.common.avatarRemove}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  ) : (
    <span className="relative inline-flex shrink-0">
      <PersonAvatar
        name={title}
        avatarUrl={conversationAvatarUrl(conversation, meId)}
        decorative
        className="size-9 shrink-0"
      />
      {peerLink ? <PresenceDot status={peerStatus} size="md" ring="card" decorative /> : null}
    </span>
  );

  const titleNode = editingTitle ? (
    <input
      value={titleDraft}
      onChange={(e) => setTitleDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commitTitle();
        if (e.key === 'Escape') {
          // Переименование гасит Esc само — карточка/слайдер под ним
          // не закрывается (канон инлайн-редакторов).
          e.preventDefault();
          e.stopPropagation();
          setEditingTitle(false);
        }
      }}
      onBlur={() => setEditingTitle(false)}
      autoFocus
      aria-label={ui.chat.renameTitle}
      title={ui.chat.titleSaveHint}
      maxLength={128}
      className="w-full rounded-md border border-port bg-transparent px-1.5 py-0.5 text-sm font-semibold outline-none"
    />
  ) : (
    // -mx на усечённой ОБЁРТКЕ, не на кнопке: граница клипа (truncate)
    // раздвигается на ширину ховер-пилюли, и её скругления видны с обеих
    // сторон; сама кнопка усекает длинное название (многоточие).
    <div
      className={
        peerLink || isMobile
          ? 'truncate text-sm font-semibold'
          : '-mx-1.5 truncate text-sm font-semibold'
      }
    >
      {isMobile ? (
        <button
          type="button"
          aria-label={`${ui.mobile.chat.info}: ${title}`}
          onClick={onPanelToggle}
          className="block min-h-7 max-w-full truncate text-left font-semibold"
        >
          {title}
        </button>
      ) : canEditInfo ? (
        <button
          type="button"
          onClick={startEditing}
          title={ui.chat.renameTitle}
          className="block w-fit max-w-full truncate rounded px-1.5 py-0.5 text-left hover:bg-accent"
        >
          {title}
        </button>
      ) : (
        title
      )}
    </div>
  );

  const head = (
    <>
      {isMobile && peerLink ? (
        <button
          type="button"
          aria-label={`${peerLink.displayName}, ${ui.chat.openEmployeeCard}`}
          onClick={openPeerCard}
          className="grid size-11 shrink-0 place-items-center"
        >
          {avatarNode}
        </button>
      ) : (
        avatarNode
      )}
      <div className="min-w-0">
        {titleNode}
        <div className="truncate text-xs font-medium text-muted-foreground">
          {/* Собеседника нет на месте (#1097): под именем — «В отпуске с 1 по
              24 декабря» и кто замещает; «печатает…» важнее и остаётся. */}
          <AbsenceStatusOr
            userId={typingLabel ? null : peerLink?.id}
            activeOnly
            full
            className="text-xs font-medium"
          >
            {buildSubtitle(conversation, meId, {
              typingLabel,
              peerStatus,
              onOpenMembers,
            })}
          </AbsenceStatusOr>
        </div>
      </div>
    </>
  );

  return (
    <header
      className={cn(
        'flex shrink-0 items-center border-b border-border bg-card',
        isMobile ? 'min-h-14 gap-1.5 px-2' : 'h-14 gap-3 px-4',
      )}
    >
      {isMobile && onBackToList ? (
        <button
          type="button"
          onClick={onBackToList}
          aria-label={ui.mobile.chat.backToList}
          className="flex size-11 shrink-0 items-center justify-center rounded-lg text-foreground transition-colors active:bg-accent"
        >
          <ArrowLeft className="size-5" strokeWidth={1.9} />
        </button>
      ) : null}
      {peerLink && !isMobile ? (
        <button
          type="button"
          data-slot="direct-header"
          onClick={openPeerCard}
          // Скринридер: имя человека + действие (действие — из i18n).
          aria-label={`${peerLink.displayName}, ${ui.chat.openEmployeeCard}`}
          // Подсказка при наведении — человек, не название действия (#728).
          title={peerLink.displayName}
          // Подложка расширяет кнопку на px-1.5 с обеих сторон, поэтому
          // отрицательный отступ равен padding'у (-ml-1.5): аватар стоит на той
          // же вертикали, что в шапках групп/«Заметок» (замер: avatar.x =
          // header.x + px-4) — переключение бесед не двигает контент. Фокус —
          // ring: `border-ring` без ширины границы невидим (border нет).
          className={cn(
            'flex min-w-0 flex-1 cursor-pointer items-center rounded-lg py-1.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring',
            isMobile ? 'gap-2 px-1' : '-ml-1.5 flex-initial gap-3 px-1.5',
          )}
        >
          {head}
        </button>
      ) : (
        <div className={cn('flex min-w-0 items-center', isMobile ? 'flex-1 gap-2' : 'gap-3')}>
          {head}
        </div>
      )}
      {canEditInfo ? (
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={onAvatarPicked}
          aria-hidden
          tabIndex={-1}
        />
      ) : null}
      <ConversationBarActions
        isMobile={isMobile}
        linkedCardLabel={linkedCard?.label}
        onOpenLinkedCard={linkedCard ? () => openCard(linkedCard.ref) : undefined}
        showAddMembers={showMembersControls && canAddMembers(conversation)}
        onAddMembers={onAddMembers}
        showThreads={conversation.type === 'project_channel'}
        threadsActive={threadsActive}
        onOpenThreads={onOpenThreads}
        onOpenSearch={onOpenSearch}
        panelOpen={panelOpen}
        onPanelToggle={onPanelToggle}
      />
    </header>
  );
}
