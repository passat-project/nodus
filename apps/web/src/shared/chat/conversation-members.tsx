// Панель участников и окно добавления — две поверхности ОДНОГО процесса
// «участники беседы» (#186): общий стор-хук, пикер людей и права матрицы.
// Строка участника — отдельный файл (`conversation-member-row.tsx`, #728).
import { ChevronDown, ChevronRight, Search, UserPlus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { Input } from '@nodus/ui/components/input';

import { useAuthStore } from '../auth-store.js';
import { MemberRow } from './conversation-member-row.js';
import { canAddMembers } from './conversations.js';
import { useConversationMembers } from './manage-api.js';

/** Окно добавления — свой файл (#1084, I5); реэкспорт для потребителей. */
export { AddMembersDialog } from './conversation-members-add.js';

/** Пункты меню строки участника — в файле строки; реэкспорт для потребителей
 *  и unit-теста прав матрицы (#186). */
export { memberRowActions } from './conversation-member-row.js';

/**
 * Панель участников беседы (#186): список с ролями (владелец/модератор),
 * поиск, «Добавить», меню строки «⋯» (назначить/снять модератора, удалить —
 * по правам матрицы). Рендерится в колонке панели беседы (та же геометрия
 * 1:1, view-переключение в chat-side-panel). Строка участника — переход в
 * карточку сотрудника с личным диалогом (#728).
 */

/** Контент панели участников (заголовок/закрытие — у колонки chat-side-panel). */
export function ConversationMembersPanel({
  conversation,
  onAddMembers,
}: {
  conversation: ConversationListItem;
  onAddMembers: () => void;
}) {
  // Сброс поиска и раскрытой секции «Уволенные» через `key` (#1686),
  // чтобы при смене беседы не улетал лишний запрос со старыми фильтрами.
  return (
    <ConversationMembersPanelInner
      key={conversation.id}
      conversation={conversation}
      onAddMembers={onAddMembers}
    />
  );
}

function ConversationMembersPanelInner({
  conversation,
  onAddMembers,
}: {
  conversation: ConversationListItem;
  onAddMembers: () => void;
}) {
  const meId = useAuthStore((s) => s.user?.id);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [showDeactivated, setShowDeactivated] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const query = useConversationMembers(conversation.id, debounced);
  const members = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );
  // Свёрнутая секция «Уволенные (N)» (#1686): число с сервера приходит только
  // владельцу чата, модератору (`admin`) и системному админу (`core.admin`).
  const deactivatedCount = conversation.deactivatedMembersCount ?? 0;
  const deactivatedQuery = useConversationMembers(conversation.id, debounced, {
    enabled: showDeactivated && deactivatedCount > 0,
    deactivatedOnly: true,
  });
  const deactivatedMembers = useMemo(
    () => deactivatedQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [deactivatedQuery.data],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 pt-3 pb-2">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={ui.chat.membersSearchPlaceholder}
            aria-label={ui.chat.membersSearchPlaceholder}
            className="h-8 pl-8 text-sm"
          />
        </div>
        {/* Тихое действие панели (#1084, канон: outline-«угольки» в панелях
            запрещены) — значок «добавить человека» с подсказкой. */}
        {canAddMembers(conversation) ? (
          <Button
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
            aria-label={ui.chat.membersAddMore}
            title={ui.chat.membersAddMore}
            onClick={onAddMembers}
          >
            <UserPlus className="size-4" strokeWidth={1.75} aria-hidden />
          </Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {members.length > 0 ? (
          members.map((member) => (
            <MemberRow
              key={member.user.id}
              conversation={conversation}
              member={member}
              meId={meId}
            />
          ))
        ) : (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            {ui.chat.membersEmpty}
          </p>
        )}
        {query.hasNextPage ? (
          <div className="px-4 pt-2">
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-muted-foreground"
              onClick={() => void query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
            >
              {ui.common.showAll}
            </Button>
          </div>
        ) : null}
        {deactivatedCount > 0 ? (
          <div className="mt-2 pt-2">
            <button
              type="button"
              data-slot="deactivated-members-toggle"
              aria-expanded={showDeactivated}
              onClick={() => setShowDeactivated((prev) => !prev)}
              className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
            >
              {showDeactivated ? (
                <ChevronDown className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
              ) : (
                <ChevronRight className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
              )}
              <span className="optical-center">{ui.chat.deactivatedMembersSection}</span>
              <CountBadge count={deactivatedCount} tone="muted" className="ml-auto" />
            </button>
            {showDeactivated ? (
              <div className="pt-1">
                {deactivatedQuery.isError ? (
                  <p className="px-4 py-3 text-center text-xs text-muted-foreground">
                    {ui.common.loadError}
                  </p>
                ) : deactivatedMembers.length > 0 ? (
                  deactivatedMembers.map((member) => (
                    <MemberRow
                      key={member.user.id}
                      conversation={conversation}
                      member={member}
                      meId={meId}
                    />
                  ))
                ) : deactivatedQuery.isLoading ? null : (
                  <p className="px-4 py-3 text-center text-xs text-muted-foreground">
                    {ui.chat.deactivatedMembersEmpty}
                  </p>
                )}
                {deactivatedQuery.hasNextPage ? (
                  <div className="px-4 pt-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="w-full text-muted-foreground"
                      onClick={() => void deactivatedQuery.fetchNextPage()}
                      disabled={deactivatedQuery.isFetchingNextPage}
                    >
                      {ui.common.showAll}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
