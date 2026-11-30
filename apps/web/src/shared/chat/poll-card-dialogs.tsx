import type { PollOptionView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { PersonAvatar } from '../ui/person-avatar.js';
import { usePollVoters } from './poll-mutations.js';

/** Список «кто голосовал» (#1121): только открытый опрос; запрос ленивый —
 *  уходит при первом открытии окна. */
export function PollVotersDialog({
  conversationId,
  messageId,
  question,
  options,
  open,
  onOpenChange,
}: {
  conversationId: string;
  messageId: string;
  question: string;
  options: PollOptionView[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const voters = usePollVoters(conversationId, messageId, open);
  const optionById = new Map(options.map((option) => [option.id, option]));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{ui.chat.poll.votersTitle}</DialogTitle>
          <DialogDescription>{question}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[55vh] overflow-y-auto pr-1">
          {voters.isLoading ? (
            <div className="py-6 text-center text-sm text-muted-foreground">
              {ui.common.loading}
            </div>
          ) : voters.data && voters.data.items.length > 0 ? (
            <div className="flex flex-col gap-1">
              {voters.data.items.map((item) => (
                <div key={item.user.id} className="flex items-start gap-2 rounded-lg px-1 py-1.5">
                  <PersonAvatar
                    name={item.user.displayName}
                    avatarUrl={item.user.avatarUrl}
                    className="size-6"
                    decorative
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{item.user.displayName}</span>
                    <span className="block text-xs text-muted-foreground">
                      {item.optionIds
                        .map((id) => optionById.get(id)?.text)
                        .filter((text): text is string => Boolean(text))
                        .join(', ')}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-6 text-center text-sm text-muted-foreground">
              {ui.chat.poll.votersEmpty}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Подтверждение досрочного завершения опроса (#1121). */
export function PollCloseDialog({
  open,
  onOpenChange,
  onConfirm,
  pending,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  pending: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{ui.chat.poll.closeTitle}</DialogTitle>
          <DialogDescription>{ui.chat.poll.closeBody}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="h-8 rounded-lg px-3 text-sm hover:bg-accent"
          >
            {ui.chat.poll.cancel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={pending}
            className="h-8 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {ui.chat.poll.closeAction}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
