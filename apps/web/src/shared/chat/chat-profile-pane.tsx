import {
  Bell,
  BellOff,
  CornerUpLeft,
  FileText,
  Image as ImageIcon,
  Link2,
  LogOut,
  Music,
  Star,
  Trash2,
  Users,
  Video,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { ConversationListItem, VaultCounts, VaultItemType } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import {
  backlinkTargetFromConversation,
  useEntityBacklinksCount,
  type BacklinkTarget,
} from './backlinks-api.js';
import { useConversations } from './chat-queries.js';
import { chatConversationUrl } from './messenger-nav.js';
import { useUpdateConversation } from './conversation-actions.js';
import { ConversationAvatar } from './conversation-avatar.js';
import {
  canDeleteConversation,
  canLeaveConversation,
  conversationTitle,
  isConversationEffectivelyMuted,
} from './conversations.js';
import { useConversationSubtitle } from './conversation-subtitle.js';
import { useConversationVaultCounts } from './vault-api.js';
import { useAuthStore } from '../auth-store.js';

/** Ленивая загрузка диалога выхода из чата, чтобы не раздувать стартовый бандл. */
const LeaveConversationDialog = lazy(() =>
  import('./chat-confirm-dialogs.js').then((m) => ({ default: m.LeaveConversationDialog })),
);

/** Ленивая загрузка диалога полного удаления чата, чтобы не раздувать стартовый бандл. */
const AdminDeleteConversationDialog = lazy(() =>
  import('./chat-confirm-dialogs.js').then((m) => ({ default: m.AdminDeleteConversationDialog })),
);

/**
 * Панель-профиль беседы (#211, ревизия владельца 05.10 — модель Telegram):
 * большой аватар, название, живая подпись (та же логика, что у бара) и
 * действия «Звук» (mute — тот же PATCH, что в ПКМ-меню) и «Копировать
 * ссылку»; ниже — кликабельные категории-счётчики (O(1) из денормализованных
 * stats) без превью: клик открывает окно категории (vault-window). Пустые
 * категории скрыты, как в Telegram.
 */
export function ChatProfilePane({
  conversationId,
  conversation,
  backlinkTarget,
  copyLinkOverride,
  extraVaultCounts,
  favoritesCount = 0,
  onOpenVaultType,
  onOpenFavorites,
  onOpenBacklinks,
  onOpenMembers,
  showChatActions = false,
  onConversationRemoved,
}: {
  /** Идентификатор беседы; может быть `null`/`undefined` для пустой папки проекта (Р10 #1395) или задачи без чата (#495). */
  conversationId?: string | null;
  /** Строка «Участники · N» над категориями (хост без шапки беседы —
   *  панель «О задаче», #252): открывает вид участников. */
  onOpenMembers?: () => void;
  /** Беседа из кэша хоста; карточки-хосты могут не передать — берём из списка. */
  conversation?: ConversationListItem | null;
  /** Явная цель для раздела «Обратные ссылки» (если не передана — определяется по `conversation`). */
  backlinkTarget?: BacklinkTarget | null;
  /** Переопределение URL для кнопки «Копировать ссылку» (например, карточка задачи вместо чата, #1961). */
  copyLinkOverride?: string | null;
  /** Дополнительные счётчики категорий из самой сущности (например, файлы карточки задачи #495). */
  extraVaultCounts?: Partial<VaultCounts>;
  /** Число личных закладок текущего пользователя в этой беседе (скрыто при 0). */
  favoritesCount?: number;
  onOpenVaultType?: (type: VaultItemType) => void;
  /** Открыть окно «Избранное» текущей беседы поверх правой панели. */
  onOpenFavorites?: () => void;
  /** Открыть окно «Обратные ссылки» (#1395). */
  onOpenBacklinks?: () => void;
  /** Показывать действия выхода и полного удаления (только в мессенджере, не в карточках сущностей). */
  showChatActions?: boolean;
  /** Вызывается после успешного выхода или удаления беседы. */
  onConversationRemoved?: () => void;
}) {
  const meId = useAuthStore((s) => s.user?.id);
  const permissions = useAuthStore((s) => s.user?.permissions);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const list = useConversations();
  const item =
    conversation ??
    (conversationId ? (list.data?.items.find((c) => c.id === conversationId) ?? null) : null);
  const counts = useConversationVaultCounts(conversationId ?? '', Boolean(conversationId));
  const effectiveBacklinkTarget = backlinkTarget ?? backlinkTargetFromConversation(item);
  const backlinksCountQuery = useEntityBacklinksCount(
    effectiveBacklinkTarget,
    Boolean(onOpenBacklinks),
  );
  const hasExtraCounts = Boolean(
    extraVaultCounts && Object.values(extraVaultCounts).some((n) => (n ?? 0) > 0),
  );
  const backlinksCount = backlinksCountQuery.data?.count ?? 0;
  const update = useUpdateConversation();
  const subtitle = useConversationSubtitle(item);
  const canLeave = Boolean(showChatActions && item && canLeaveConversation(item));
  const canDelete = Boolean(
    showChatActions && item && canDeleteConversation(item, permissions, meId),
  );
  const isChannel = item?.type === 'project_channel';

  useEffect(() => {
    setLeaveOpen(false);
    setDeleteOpen(false);
  }, [item?.id]);

  // Сбрасываем флаги диалогов при живом отзыве права (смена роли по WS или
  // прав в authStore), чтобы диалог не открылся самопроизвольно при возврате права.
  useEffect(() => {
    if (!canLeave) setLeaveOpen(false);
  }, [canLeave]);

  useEffect(() => {
    if (!canDelete) setDeleteOpen(false);
  }, [canDelete]);

  const isMuted = isConversationEffectivelyMuted(item);

  function toggleMute() {
    if (!item) return;
    update.mutate({ id: item.id, body: { muted: !isMuted } });
  }

  async function copyLink() {
    if (!copyLinkOverride && !conversationId) return;
    try {
      // В карточке задачи `copyLinkOverride` копирует ссылку на саму задачу (#1961);
      // в мессенджере ссылка несёт вкладку по типу беседы (#1062).
      const url =
        copyLinkOverride ??
        `${window.location.origin}${chatConversationUrl(conversationId!, { type: item?.type })}`;
      await navigator.clipboard.writeText(url);
      toast(ui.common.linkCopied);
    } catch {
      /* буфер обмена недоступен — без тоста */
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {item ? (
        <div className="flex shrink-0 flex-col items-center gap-1.5 px-4 pb-4">
          <ConversationAvatar conversation={item} meId={meId} className="size-20" />
          <div className="mt-1 w-full text-center">
            <div className="truncate text-sm font-semibold">{conversationTitle(item, meId)}</div>
            <div className="truncate text-xs font-medium text-muted-foreground">{subtitle}</div>
          </div>
          <div className="mt-2 flex items-center justify-center gap-2">
            {/* В read-only беседе у пользователя нет строки членства, PATCH /conversations/:id вернёт 404 (#1916). */}
            {!item.readOnly ? (
              <Button variant="outline" size="sm" onClick={toggleMute}>
                {isMuted ? <BellOff data-testid="muted" /> : <Bell />}
                {ui.chat.profileSound}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => void copyLink()}>
              <Link2 />
              {ui.common.copyLink}
            </Button>
          </div>
        </div>
      ) : null}
      <nav className="flex flex-col gap-0.5" aria-label={ui.chat.panelTitle}>
        {item && onOpenMembers ? (
          <button
            type="button"
            onClick={onOpenMembers}
            className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
          >
            <Users className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <span className="flex-1 truncate text-sm">{ui.chat.membersPanelTitle}</span>
            <span className="font-mono text-label-sm tabular-nums text-muted-foreground">
              {item.membersCount}
            </span>
          </button>
        ) : null}
        {(conversationId || hasExtraCounts) && onOpenVaultType
          ? (
              [
                ['image', ui.chat.vaultImages, ImageIcon],
                ['video', ui.chat.vaultVideos, Video],
                ['audio', ui.chat.vaultAudios, Music],
                ['document', ui.chat.vaultFiles, FileText],
                ['link', ui.chat.vaultLinks, Link2],
              ] as const
            ).map(([type, label, Icon]) => {
              const count = (counts.data?.[type] ?? 0) + (extraVaultCounts?.[type] ?? 0);
              if (count === 0) return null;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => onOpenVaultType(type)}
                  title={ui.chat.vaultOpenCategory}
                  className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span className="flex-1 truncate text-sm">{label}</span>
                  <span className="font-mono text-label-sm tabular-nums text-muted-foreground">
                    {count}
                  </span>
                </button>
              );
            })
          : null}
        {/* Обратные ссылки (В3/Р10 #1395): сразу под «Ссылки», скрыты при 0. */}
        {effectiveBacklinkTarget && onOpenBacklinks && backlinksCount > 0 ? (
          <button
            type="button"
            onClick={onOpenBacklinks}
            className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
          >
            <CornerUpLeft className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <span className="flex-1 truncate text-sm">{ui.chat.entityMentions.backlinksTitle}</span>
            <span className="font-mono text-label-sm tabular-nums text-muted-foreground">
              {backlinksCount}
            </span>
          </button>
        ) : null}
        {/* Личное «Избранное» текущей беседы (скрыто при 0, как остальные категории). */}
        {conversationId && onOpenFavorites && favoritesCount > 0 ? (
          <button
            type="button"
            onClick={onOpenFavorites}
            title={ui.chat.vaultOpenCategory}
            className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
          >
            <Star className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <span className="flex-1 truncate text-sm">{ui.chat.favoritesTab}</span>
            <span className="font-mono text-label-sm tabular-nums text-muted-foreground">
              {favoritesCount}
            </span>
          </button>
        ) : null}
      </nav>
      {item && (canLeave || canDelete) ? (
        <div className="mt-auto flex flex-col gap-0.5 pt-4">
          {canLeave ? (
            <button
              type="button"
              onClick={() => setLeaveOpen(true)}
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <LogOut className="size-4 shrink-0" strokeWidth={1.75} />
              <span>{isChannel ? ui.chat.leaveChannel : ui.chat.leaveChat}</span>
            </button>
          ) : null}
          {canDelete ? (
            <button
              type="button"
              onClick={() => setDeleteOpen(true)}
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-muted-foreground/80 transition-colors hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="size-4 shrink-0" strokeWidth={1.75} />
              <span>{isChannel ? ui.chat.adminDeleteChannel : ui.chat.adminDeleteChat}</span>
            </button>
          ) : null}
          {canLeave && leaveOpen ? (
            <Suspense fallback={null}>
              <LeaveConversationDialog
                conversation={item}
                open={leaveOpen}
                onOpenChange={setLeaveOpen}
                onCompleted={onConversationRemoved}
              />
            </Suspense>
          ) : null}
          {canDelete && deleteOpen ? (
            <Suspense fallback={null}>
              <AdminDeleteConversationDialog
                conversation={item}
                open={deleteOpen}
                onOpenChange={setDeleteOpen}
                onCompleted={onConversationRemoved}
              />
            </Suspense>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
