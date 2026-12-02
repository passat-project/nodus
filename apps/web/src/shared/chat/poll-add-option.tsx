import { ui } from '@nodus/contracts';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Input } from '@nodus/ui/components/input';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { usePollAddOption } from './poll-mutations.js';

/**
 * «Добавить вариант» в открытом опросе (#1121): любой участник вводит свой
 * вариант, он сразу появляется у всех и доступен для голосования.
 */
export function PollAddOptionAction({
  conversationId,
  messageId,
  disabled,
}: {
  conversationId: string;
  messageId: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const add = usePollAddOption(conversationId);

  function submit(): void {
    const value = text.trim();
    if (!value || add.isPending) return;
    add.mutate(
      { messageId, text: value },
      {
        onSuccess: () => {
          setOpen(false);
          setText('');
        },
      },
    );
  }

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="inline-flex h-5 items-center gap-1 self-center text-xs text-current/70 transition-colors hover:text-current disabled:cursor-default disabled:opacity-50"
      >
        <Plus className="size-3.5" strokeWidth={2} aria-hidden />
        {ui.chat.poll.addOption}
      </button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setText('');
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{ui.chat.poll.addOption}</DialogTitle>
          </DialogHeader>
          <Input
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={100}
            placeholder={ui.chat.poll.addOptionPlaceholder}
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            }}
          />
          <DialogFooter>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="h-8 rounded-lg px-3 text-sm hover:bg-accent"
            >
              {ui.chat.poll.cancel}
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={!text.trim() || add.isPending}
              className="h-8 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {ui.chat.poll.addOptionSubmit}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
