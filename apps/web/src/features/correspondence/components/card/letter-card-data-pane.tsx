import type { Ref } from 'react';
import { Waypoints } from 'lucide-react';
import { ui, type LetterDetail } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { ActionBarCompactProvider } from '../../../../shared/ui/entity-card/action-bar-compact.js';
import { CardDataColumn } from '../../../../shared/ui/entity-card/card-data-column.js';
import { LetterActionBar } from './letter-action-bar.js';
import { LetterAttachedRefsBlock } from './letter-attached-refs.js';
import { LetterAttributes } from './letter-attributes.js';
import { LetterFieldsBoard } from './letter-fields-board.js';
import { LetterFilesBlock } from './letter-files-block.js';
import { LetterResolutionBlock } from './letter-resolution-block.js';
import { SpamConfirmDialog } from '../spam-confirm-dialog.js';
import { InviteParticipantDialog } from './invite-participant-dialog.js';

/** Общие диалоги карточки письма (подтверждение спама и приглашение в обсуждение). */
export function LetterCardDialogs({
  letterId,
  spamOpen,
  onSpamOpenChange,
  onConfirmSpam,
  inviteOpen,
  onInviteOpenChange,
}: {
  letterId: string;
  spamOpen: boolean;
  onSpamOpenChange: (open: boolean) => void;
  onConfirmSpam: () => void;
  inviteOpen: boolean;
  onInviteOpenChange: (open: boolean) => void;
}) {
  return (
    <>
      <SpamConfirmDialog
        open={spamOpen}
        onCancel={() => onSpamOpenChange(false)}
        onConfirm={onConfirmSpam}
      />
      <InviteParticipantDialog
        letterId={letterId}
        open={inviteOpen}
        onOpenChange={onInviteOpenChange}
      />
    </>
  );
}

/**
 * Левая панель данных карточки письма: шапка-переключатель связей,
 * резолюция, реквизиты, вложения и замоноличенный нижний бар действий.
 */
export function LetterCardDataPane({
  letter,
  branchOpen,
  onToggleBranch,
  activeFileId,
  onOpenAttachment,
  actionBarRef,
  compact = false,
  onInvite,
  onDeleteSpam,
}: {
  letter: LetterDetail;
  branchOpen: boolean;
  onToggleBranch: () => void;
  activeFileId: string | null;
  onOpenAttachment: (attachmentId: string) => void;
  actionBarRef?: Ref<HTMLDivElement>;
  compact?: boolean;
  onInvite: () => void;
  onDeleteSpam: () => void;
}) {
  return (
    <>
      <CardDataColumn
        gutter={
          <button
            type="button"
            onClick={onToggleBranch}
            aria-expanded={branchOpen}
            aria-label={ui.letters.relations.toggle}
            title={ui.letters.relations.toggle}
            className={cn(
              'rounded-lg p-1.5 transition-colors hover:bg-accent',
              branchOpen ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            <Waypoints className="size-4" strokeWidth={1.75} />
          </button>
        }
      >
        <LetterResolutionBlock letter={letter} />
        <LetterFieldsBoard letter={letter} />
        <LetterAttributes letter={letter} />
        <LetterAttachedRefsBlock letter={letter} />
        <LetterFilesBlock letter={letter} activeId={activeFileId} onOpen={onOpenAttachment} />
      </CardDataColumn>
      <div
        ref={actionBarRef}
        className="flex h-16 min-w-0 shrink-0 items-center overflow-hidden border-t border-border bg-card px-5"
      >
        <ActionBarCompactProvider compact={compact}>
          <LetterActionBar letter={letter} onInvite={onInvite} onDeleteSpam={onDeleteSpam} />
        </ActionBarCompactProvider>
      </div>
    </>
  );
}
