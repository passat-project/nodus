import { useEffect, useState } from 'react';
import { Check, FileSignature, Lock, Search } from 'lucide-react';
import type { LetterDetail } from '@nodus/contracts';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { useUsersSearch } from '../../../../shared/api/users-list.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import type { WindowSectionControl } from '../../../../shared/workflow/transition-window/window-sections.js';

const t = ui.letters.outgoing;

/**
 * Секция окна `confirm_actor` (#464):
 * - режим подписанта (`pickActor = false`): выбор способа подписи («На бумаге» —
 *   доступно, «Электронная подпись» — зарезервировано до #466);
 * - режим канцелярии (`pickActor = true`, кнопка «Подписано на бумаге»): выбор
 *   сотрудника, который подписал документ на бумаге (быстрый список из
 *   настройки компании `defaultSigners` + поиск по сотрудникам).
 */
export function ConfirmActorSection({
  letter,
  ctl,
  pickActor,
}: {
  letter: LetterDetail;
  ctl: WindowSectionControl;
  /** true — канцелярия фиксирует бумажную подпись за выбранного сотрудника. */
  pickActor: boolean;
}) {
  const [selectedUserId, setSelectedUserId] = useState<string | null>(
    letter.defaultSigners?.[0]?.id ?? null,
  );
  const [search, setSearch] = useState('');
  const { data: foundUsers } = useUsersSearch(search);

  const { setConfirmActor } = ctl;
  useEffect(() => {
    if (!pickActor) {
      setConfirmActor({ method: 'paper' });
      return;
    }
    setConfirmActor(selectedUserId ? { method: 'paper', actorUserId: selectedUserId } : null);
  }, [pickActor, selectedUserId, setConfirmActor]);

  if (!pickActor) {
    return (
      <div className="flex flex-col gap-2">
        <div
          role="radiogroup"
          aria-label={t.signMethodLabel}
          className="grid grid-cols-1 gap-2 sm:grid-cols-2"
        >
          <button
            type="button"
            role="radio"
            aria-checked
            disabled={ctl.disabled}
            className="flex items-start gap-2.5 rounded-[10px] border border-primary bg-primary/5 p-3 text-left transition-colors"
          >
            <FileSignature className="mt-0.5 size-4 shrink-0 text-primary" strokeWidth={1.75} />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-medium text-foreground">{t.signedOnPaper}</span>
              <span className="text-xs text-muted-foreground">{t.signedScanRequired}</span>
            </span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={false}
            disabled
            className="flex cursor-not-allowed items-start gap-2.5 rounded-[10px] border border-border bg-muted/40 p-3 text-left opacity-60"
          >
            <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-medium text-muted-foreground">{t.signedByEsign}</span>
              <span className="text-xs text-muted-foreground">{t.esignUnavailable}</span>
            </span>
          </button>
        </div>
      </div>
    );
  }

  const defaults = letter.defaultSigners ?? [];
  const defaultIds = new Set(defaults.map((u) => u.id));
  const q = search.trim();
  // Фильтрация подписантов по умолчанию с fallback по раскладке клавиатуры.
  const matchingDefaults = filterWithLayoutFallback(defaults, q, (u, needle) =>
    u.displayName.toLowerCase().includes(needle),
  );
  const extraUsers = (foundUsers?.items ?? []).filter((u) => !defaultIds.has(u.id));
  const candidates = q
    ? [...matchingDefaults, ...extraUsers]
    : defaults.length > 0
      ? defaults
      : extraUsers;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          disabled={ctl.disabled}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t.signPersonPlaceholder}
          aria-label={t.signPersonLabel}
          className="h-8 pl-8 text-sm"
        />
      </div>
      <div
        role="listbox"
        aria-label={t.signPersonLabel}
        className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-[10px] border border-border p-1"
      >
        {candidates.map((user) => {
          const active = selectedUserId === user.id;
          return (
            <button
              key={user.id}
              type="button"
              role="option"
              aria-selected={active}
              disabled={ctl.disabled}
              onClick={() => setSelectedUserId(user.id)}
              className={cn(
                'flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
                active
                  ? 'bg-accent text-foreground'
                  : 'text-secondary-foreground hover:bg-accent/60',
              )}
            >
              <PersonAvatar name={user.displayName} avatarUrl={user.avatarUrl} className="size-6" />
              <span className="min-w-0 flex-1 truncate">{user.displayName}</span>
              {active ? <Check className="size-4 shrink-0 text-primary" strokeWidth={2} /> : null}
            </button>
          );
        })}
        {candidates.length === 0 ? (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">
            {ui.filters.notFound}
          </p>
        ) : null}
      </div>
    </div>
  );
}
