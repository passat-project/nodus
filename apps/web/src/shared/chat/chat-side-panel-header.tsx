import { ArrowLeft, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Верхняя строка боковой панели беседы (`ChatSidePanel`, I5):
 * выровнена по высоте бара хоста (`headerClass`), показывает название текущего вида
 * и стрелку «назад» (если открыта поверх «О чате/канале») или крестик закрытия.
 */
export function ChatSidePanelHeader({
  view,
  open,
  isNotes,
  title,
  headerClass,
  onClose,
  onMembersClose,
  onThreadsClose,
}: {
  view: 'files' | 'members' | 'threads';
  open: boolean;
  isNotes: boolean;
  title: string;
  headerClass: string;
  onClose: () => void;
  onMembersClose?: () => void;
  onThreadsClose?: () => void;
}) {
  const showLeftControl = view === 'members' || (view === 'threads' && open);
  const leftLabel =
    view === 'threads' ? ui.chat.threadsBack : open ? ui.chat.membersBack : ui.common.close;
  const heading =
    view === 'members'
      ? ui.chat.membersPanelTitle
      : view === 'threads'
        ? ui.chat.threadsPanelTitle
        : isNotes
          ? ui.chat.notes
          : title;

  return (
    <div
      className={cn('flex shrink-0 items-center gap-2 border-b border-border px-3', headerClass)}
    >
      {showLeftControl ? (
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 hover:bg-accent"
          onClick={view === 'threads' ? (onThreadsClose ?? onClose) : (onMembersClose ?? onClose)}
          aria-label={leftLabel}
          title={leftLabel}
        >
          {open ? <ArrowLeft /> : <X />}
        </Button>
      ) : null}
      <NodeLabel label={heading} />
      {!showLeftControl ? (
        <Button
          variant="ghost"
          size="icon"
          className="ml-auto shrink-0 hover:bg-accent"
          onClick={view === 'threads' ? (onThreadsClose ?? onClose) : onClose}
          aria-label={ui.common.close}
        >
          <X />
        </Button>
      ) : null}
    </div>
  );
}
