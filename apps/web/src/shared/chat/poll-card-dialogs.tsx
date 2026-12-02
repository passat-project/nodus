import type { ChatMessage, PollOptionView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Users } from 'lucide-react';
import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../ui/person-avatar.js';
import { usePollVoters } from './poll-mutations.js';

/** Ссылка «Посмотреть голоса (N)» в нижней строке пузыря чата (#1121):
 *  по центру, на одной линии со временем. */
export function PollMetaLink({ message, disabled }: { message: ChatMessage; disabled?: boolean }) {
  const poll = message.poll;
  if (!poll) return null;
  // Реакции живут строкой ниже: ссылку поднимаем, чтобы не наезжать на них.
  const raised = message.reactions.length > 0;
  return (
    <span
      className={cn(
        'pointer-events-none absolute inset-x-0 flex justify-center pr-14',
        raised ? 'bottom-[26px]' : 'bottom-[3px]',
      )}
    >
      <PollVotersLink
        conversationId={message.conversationId}
        messageId={message.id}
        question={poll.question}
        options={poll.options}
        count={poll.totalVoters}
        anonymous={poll.anonymous}
        resultsVisible={
          poll.resultsVisible ||
          poll.closed ||
          (poll.closesAt !== null && new Date(poll.closesAt).getTime() <= Date.now())
        }
        disabled={disabled}
      />
    </span>
  );
}

/** Ссылка «Посмотреть голоса (N)» в нижней строке пузыря (#1121):
 *  открывает список и грузит его лениво — только по клику. */
export function PollVotersLink({
  conversationId,
  messageId,
  question,
  options,
  count,
  anonymous = false,
  resultsVisible = true,
  disabled,
}: {
  conversationId: string;
  messageId: string;
  question: string;
  options: PollOptionView[];
  count: number;
  anonymous?: boolean;
  resultsVisible?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        className="pointer-events-auto inline-flex h-4 items-center gap-1 whitespace-nowrap text-xs text-current/70 transition-colors hover:text-current disabled:cursor-default disabled:opacity-50"
      >
        <Users className="size-3.5" strokeWidth={2} aria-hidden />
        {ui.chat.poll.viewVotes(count)}
      </button>
      <PollVotersDialog
        conversationId={conversationId}
        messageId={messageId}
        question={question}
        options={options}
        anonymous={anonymous}
        resultsVisible={resultsVisible}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

/** Список «кто голосовал» (#1121): открытый опрос с видимыми результатами;
 *  в анонимном и до голосования окно объясняет, почему имён нет. Запрос
 *  ленивый — уходит при первом открытии окна. */
export function PollVotersDialog({
  conversationId,
  messageId,
  question,
  options,
  anonymous = false,
  resultsVisible = true,
  open,
  onOpenChange,
}: {
  conversationId: string;
  messageId: string;
  question: string;
  options: PollOptionView[];
  anonymous?: boolean;
  resultsVisible?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const voters = usePollVoters(conversationId, messageId, open && !anonymous && resultsVisible);
  const optionById = new Map(options.map((option) => [option.id, option]));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{ui.chat.poll.votersTitle}</DialogTitle>
          <DialogDescription>{question}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[55vh] overflow-y-auto pr-1">
          {anonymous ? (
            <div className="py-6 text-center text-sm text-muted-foreground">
              {ui.chat.poll.votersAnonymous}
            </div>
          ) : !resultsVisible ? (
            <div className="py-6 text-center text-sm text-muted-foreground">
              {ui.chat.poll.votersHidden}
            </div>
          ) : voters.isLoading ? (
            <div className="py-6 text-center text-sm text-muted-foreground">
              {ui.common.loading}
            </div>
          ) : voters.isError ? (
            <div className="py-6 text-center text-sm text-muted-foreground">
              {ui.chat.poll.votersError}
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
