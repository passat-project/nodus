import { ChevronRight, FileText, Image as ImageIcon, Link2, Music, Video } from 'lucide-react';
import type { VaultItemType } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';

import { useAuthStore } from '../auth-store.js';
import { useConversations } from './chat-queries.js';
import { ConversationAvatar } from './conversation-avatar.js';
import { conversationTitle } from './conversations.js';
import type { NotesSourceId } from './notes-flow.js';
import { useFavoriteSources } from './vault-api.js';
import { NotesGlyph } from '../ui/notes-glyph.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { formatDateTimeShort, withoutPatronymic } from '../lib/format.js';

export type { NotesSourceId };

/**
 * Панель «Избранное по чатам» (#211 Ф3, реф Telegram Saved Messages):
 * контент правой панели чата «Избранное» — кликабельные категории-счётчики
 * (ревизия 05.10, окно категории поверх панели; счётчики — ПО КАРТОЧКАМ
 * звёзд из /chat/favorites/sources, НЕ stats беседы «Избранное») + список
 * чатов-источников (аватар, название, дата последней закладки, счётчик);
 * первым — псевдоисточник «Записи». Клик по источнику — хост открывает
 * окно-фильтр (лента, отфильтрованная по источнику). Пустые категории скрыты.
 */
export function NotesSourcesPane({
  onOpenSource,
  onOpenVaultType,
}: {
  onOpenSource: (source: NotesSourceId) => void;
  onOpenVaultType: (type: VaultItemType) => void;
}) {
  const meId = useAuthStore((s) => s.user?.id ?? null);
  const sources = useFavoriteSources();
  const { data: conversations } = useConversations();
  const byId = new Map((conversations?.items ?? []).map((c) => [c.id, c]));
  const list = sources.data?.sources ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Категории-счётчики всего избранного (ревизия 05.10): клик — окно
          категории поверх панели, те же списки, что у обычных чатов. */}
      <nav className="flex shrink-0 flex-col gap-0.5" aria-label={ui.chat.vaultSources}>
        {(
          [
            ['image', ui.chat.vaultImages, ImageIcon],
            ['video', ui.chat.vaultVideos, Video],
            ['audio', ui.chat.vaultAudios, Music],
            ['document', ui.chat.vaultFiles, FileText],
            ['link', ui.chat.vaultLinks, Link2],
          ] as const
        ).map(([type, label, Icon]) => {
          const count = sources.data?.counts[type] ?? 0;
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
        })}
      </nav>

      <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
        {/* Псевдоисточник «Записи» — первый (свои сообщения, не звёзды). */}
        <button
          type="button"
          onClick={() => onOpenSource('notes')}
          aria-label={ui.chat.vaultSourceOpen}
          className="group flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors hover:bg-accent"
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted/60">
            <NotesGlyph className="size-6" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">{ui.chat.notesFilterNotes}</span>
            <span className="block truncate text-xs text-muted-foreground tabular-nums">
              {sources.data?.notes.lastAt ? formatDateTimeShort(sources.data.notes.lastAt) : ''}
            </span>
          </span>
          <span className="font-mono text-label-sm tabular-nums text-muted-foreground">
            {sources.data?.notes.count ?? 0}
          </span>
          <ChevronRight
            className="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
            strokeWidth={1.75}
          />
        </button>

        {list.length === 0 && !sources.isLoading ? (
          <div className="flex min-h-24 items-center justify-center">
            <Empty>
              <EmptyTitle>{ui.chat.vaultSourcesEmpty}</EmptyTitle>
            </Empty>
          </div>
        ) : null}

        {list.map((source) => {
          const conversation = byId.get(source.conversationId);
          // Используем единый расчёт заголовка беседы (direct берёт имя из
          // `membersPreview`, а не сырое `conversation.title = null`, #1678);
          // для бесед вне первой страницы подхватываем `source.title` с сервера
          // в том же формате (без отчества для личных чатов), без сырого UUID.
          const resolvedConversationTitle = conversation
            ? conversationTitle(conversation, meId).trim()
            : '';
          const fallbackServerTitle = source.title
            ? source.conversationType === 'direct'
              ? withoutPatronymic(source.title)
              : source.title
            : null;
          const title =
            (resolvedConversationTitle || null) ??
            fallbackServerTitle ??
            (source.conversationType === 'task'
              ? ui.chat.taskChat
              : source.conversationType === 'letter'
                ? ui.chat.letterChat
                : ui.chat.vaultSources);
          return (
            <button
              key={source.conversationId}
              type="button"
              onClick={() => onOpenSource(source.conversationId)}
              aria-label={ui.chat.vaultSourceOpen}
              className="group flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors hover:bg-accent"
            >
              {conversation ? (
                <ConversationAvatar conversation={conversation} meId={meId} className="size-9" />
              ) : (
                <PersonAvatar name={title} className="size-9" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{title}</span>
                <span className="block truncate text-xs text-muted-foreground tabular-nums">
                  {formatDateTimeShort(source.lastFavoritedAt)}
                </span>
              </span>
              <span className="font-mono text-label-sm tabular-nums text-muted-foreground">
                {source.count}
              </span>
              <ChevronRight
                className="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                strokeWidth={1.75}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
