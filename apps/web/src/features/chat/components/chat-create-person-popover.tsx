import { Plus } from 'lucide-react';
import { ui, type UserListItem } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';

export function ChatCreatePersonPopover({
  pickQuery,
  setPickQuery,
  candidates,
  onPick,
}: {
  pickQuery: string;
  setPickQuery: (s: string) => void;
  candidates: UserListItem[];
  onPick: (id: string) => void;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex items-center gap-1 px-1.5 py-1 text-xs font-medium text-info hover:underline"
        >
          <Plus className="size-3" strokeWidth={2} />
          {ui.chat.addParticipant}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1">
        <Input
          value={pickQuery}
          onChange={(e) => setPickQuery(e.target.value)}
          placeholder={ui.chat.participantSearch}
          aria-label={ui.chat.participantSearch}
          className="h-8 mb-1 text-sm"
        />
        <div className="flex max-h-52 flex-col overflow-y-auto" data-no-scrollbar>
          {candidates.map((person: UserListItem) => (
            <button
              key={person.id}
              type="button"
              onClick={() => onPick(person.id)}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
            >
              <PersonAvatar
                name={person.displayName}
                avatarUrl={person.avatarUrl}
                decorative
                className="size-6"
              />
              <span className="truncate">{withoutPatronymic(person.displayName)}</span>
            </button>
          ))}
          {candidates.length === 0 ? (
            <span className="px-2 py-3 text-center text-xs text-muted-foreground">
              {ui.chat.forwardEmpty}
            </span>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
