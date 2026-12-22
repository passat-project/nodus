// Окно добавления участников (#186; вид — #1084): серверный поиск
// справочника, строки «аватар · имя · должность и отдел» с отметкой выбора,
// выбранные — чипы над списком. Панель участников — conversation-members.tsx.
import { Check, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ConversationListItem, Paginated, UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { api } from '../api-client.js';
import { usersKeys } from '../api/users-list.js';
import { useAuthStore } from '../auth-store.js';
import { withoutPatronymic } from '../lib/format.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { useAddMembers } from './manage-api.js';
import { useAllConversationMemberRefs } from './use-mention-sources.js';

/** Подстрочник кандидата: должность и отдел (что есть). */
function personDetails(person: UserListItem): string {
  return [person.positionName, person.departmentName].filter(Boolean).join(' · ');
}

/** Окно добавления: уже состоящие и уволенные отфильтрованы (#1029); клик
 *  по строке отмечает/снимает выбор — строка остаётся на месте, список не
 *  прыгает; главное действие — «Добавить (N)». */
export function AddMembersDialog({
  conversation,
  onClose,
}: {
  conversation: ConversationListItem;
  onClose: () => void;
}) {
  const meId = useAuthStore((s) => s.user?.id);
  const isMobile = useIsMobile();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [picked, setPicked] = useState<UserListItem[]>([]);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const { data } = useQuery({
    queryKey: usersKeys.search('add-members', debounced),
    queryFn: () => {
      const params = new URLSearchParams({ limit: '50', status: 'active' });
      if (debounced) params.set('search', debounced);
      return api<Paginated<UserListItem>>(`/directory/users?${params}`);
    },
  });
  // Подгружаем ВСЕ страницы состава беседы (101–200 участников не дублируются, #1686).
  const { memberRefs } = useAllConversationMemberRefs(conversation.id, true);

  const existing = useMemo(() => new Set(memberRefs.map((m) => m.id)), [memberRefs]);
  const candidates = useMemo(
    () =>
      (data?.items ?? []).filter(
        (u: UserListItem) => u.status === 'active' && u.id !== meId && !existing.has(u.id),
      ),
    [data, existing, meId],
  );
  const pickedIds = useMemo(() => new Set(picked.map((p) => p.id)), [picked]);

  function toggle(person: UserListItem) {
    setPicked((list) =>
      list.some((p) => p.id === person.id)
        ? list.filter((p) => p.id !== person.id)
        : [...list, person],
    );
  }

  const add = useAddMembers(conversation.id);
  function submit() {
    if (picked.length === 0) return;
    add.mutate(
      picked.map((p) => p.id),
      { onSuccess: onClose },
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-3 max-md:h-[80dvh] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{ui.chat.membersAddMore}</DialogTitle>
        </DialogHeader>
        <div data-mobile-form-body="" className="flex min-h-0 flex-1 flex-col gap-3 md:contents">
          <div className="relative shrink-0">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden
            />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={ui.chat.participantSearch}
              aria-label={ui.chat.participantSearch}
              className="h-9 pl-8 text-sm"
              autoFocus={!isMobile}
            />
          </div>
          {picked.length > 0 ? (
            isMobile ? (
              <div className="shrink-0 rounded-2xl border border-border bg-card/50 px-3 py-2.5">
                <div className="flex gap-3 overflow-x-auto pb-0.5" data-no-scrollbar>
                  {picked.map((person) => {
                    const parts = person.displayName.trim().split(/\s+/).filter(Boolean);
                    const firstName =
                      parts.length >= 2 ? parts[1]! : (parts[0] ?? person.displayName);
                    return (
                      <div
                        key={person.id}
                        className="flex w-14 shrink-0 flex-col items-center gap-1 text-center"
                      >
                        <div className="relative">
                          <PersonAvatar
                            name={person.displayName}
                            avatarUrl={person.avatarUrl}
                            decorative
                            className="size-12"
                          />
                          <button
                            type="button"
                            data-compact-btn=""
                            onClick={() => toggle(person)}
                            aria-label={`${ui.chat.removeParticipant}: ${withoutPatronymic(person.displayName)}`}
                            className="absolute -top-1 -right-1 flex size-5 items-center justify-center rounded-full border border-border bg-secondary text-secondary-foreground"
                          >
                            <X className="size-3" strokeWidth={2.2} aria-hidden />
                          </button>
                        </div>
                        <span className="w-full truncate text-xs text-foreground">{firstName}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="flex shrink-0 flex-wrap gap-1.5">
                {picked.map((person) => (
                  <span
                    key={person.id}
                    className="flex items-center gap-1.5 rounded-full bg-accent py-0.5 pr-1 pl-0.5 text-xs font-medium"
                  >
                    <PersonAvatar
                      name={person.displayName}
                      avatarUrl={person.avatarUrl}
                      decorative
                      className="size-5"
                    />
                    {withoutPatronymic(person.displayName)}
                    <button
                      type="button"
                      data-compact-btn=""
                      onClick={() => toggle(person)}
                      aria-label={`${ui.chat.removeParticipant}: ${withoutPatronymic(person.displayName)}`}
                      title={ui.chat.removeParticipant}
                      className="flex size-5 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                    >
                      <X className="size-3" strokeWidth={2} aria-hidden />
                    </button>
                  </span>
                ))}
              </div>
            )
          ) : null}
          {/* Зона списка — фиксированной высоты на десктопе, flex-1 на телефоне без двойного скролла. */}
          <div
            data-mobile-people-rows=""
            className="-mx-2 flex min-h-0 flex-1 flex-col overflow-y-auto md:h-72 md:flex-none"
          >
            {candidates.map((person: UserListItem) => {
              const selected = pickedIds.has(person.id);
              const details = personDetails(person);
              return (
                <button
                  key={person.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggle(person)}
                  className={cn(
                    'flex shrink-0 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors',
                    selected ? 'bg-accent' : 'hover:bg-accent/60',
                  )}
                >
                  <PersonAvatar
                    name={person.displayName}
                    avatarUrl={person.avatarUrl}
                    decorative
                    className="size-8 shrink-0"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {withoutPatronymic(person.displayName)}
                    </span>
                    {details ? (
                      <span className="block truncate text-xs text-muted-foreground">
                        {details}
                      </span>
                    ) : null}
                  </span>
                  <span
                    aria-hidden
                    className={cn(
                      'flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors',
                      selected
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border',
                    )}
                  >
                    {selected ? <Check className="size-3" strokeWidth={2.5} /> : null}
                  </span>
                </button>
              );
            })}
            {candidates.length === 0 ? (
              <span className="px-2 py-6 text-center text-xs text-muted-foreground">
                {ui.chat.forwardEmpty}
              </span>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {ui.common.cancel}
          </Button>
          <Button disabled={picked.length === 0 || add.isPending} onClick={submit}>
            {picked.length > 0 ? ui.chat.membersAddCount(picked.length) : ui.common.add}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
