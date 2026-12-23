// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ArrowRight, Check, Stamp, X } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail, WorkflowTransition } from '@nodus/contracts';

import {
  isLetterRegistration,
  isLetterTransitionDimmed,
  letterTransitionIcon,
} from './letter-action-modals.js';
import { LetterCardDataPane, LetterCardDialogs } from './letter-card-data-pane.js';

vi.mock('./letter-resolution-block.js', () => ({ LetterResolutionBlock: () => <div>рез</div> }));
vi.mock('./letter-fields-board.js', () => ({ LetterFieldsBoard: () => <div>поля</div> }));
vi.mock('./letter-attributes.js', () => ({ LetterAttributes: () => <div>атр</div> }));
vi.mock('./letter-attached-refs.js', () => ({ LetterAttachedRefsBlock: () => <div>ссылки</div> }));
vi.mock('./letter-files-block.js', () => ({ LetterFilesBlock: () => <div>файлы</div> }));
vi.mock('./letter-action-bar.js', async () => {
  const { useActionBarCompact } =
    await import('../../../../shared/ui/entity-card/action-bar-compact.js');
  return {
    LetterActionBar: () => {
      const compact = useActionBarCompact();
      return <div data-testid="letter-bar-compact">{String(compact)}</div>;
    },
  };
});
vi.mock('../spam-confirm-dialog.js', () => ({
  SpamConfirmDialog: ({ open, onConfirm }: { open: boolean; onConfirm: () => void }) =>
    open ? (
      <button type="button" onClick={onConfirm}>
        confirm-spam
      </button>
    ) : null,
}));
vi.mock('./invite-participant-dialog.js', () => ({
  InviteParticipantDialog: ({ open }: { open: boolean }) => (open ? <div>invite-open</div> : null),
}));

afterEach(cleanup);

describe('хелперы переходов письма и LetterCardDataPane', () => {
  it('определяет регистрацию, иконку и затемнение перехода', () => {
    const reg = {
      form: { sections: [{ kind: 'registration' }] },
      toStageState: 'active',
      blockedBy: [],
    } as unknown as WorkflowTransition;
    expect(isLetterRegistration(reg)).toBe(true);
    expect(letterTransitionIcon(reg)).toBe(Stamp);
    expect(isLetterTransitionDimmed(reg)).toBe(false);

    const done = {
      form: null,
      toStageState: 'closed',
      toStageOutcome: 'success',
      blockedBy: [{ kind: 'custom' }],
    } as unknown as WorkflowTransition;
    expect(letterTransitionIcon(done)).toBe(Check);
    expect(isLetterTransitionDimmed(done)).toBe(true);

    const cancel = {
      form: { sections: [] },
      toStageState: 'closed',
      toStageOutcome: 'cancelled',
      blockedBy: [{ kind: 'fields_required' }],
    } as unknown as WorkflowTransition;
    expect(letterTransitionIcon(cancel)).toBe(X);
    expect(isLetterTransitionDimmed(cancel)).toBe(false);

    const next = {
      form: null,
      toStageState: 'active',
      blockedBy: [],
    } as unknown as WorkflowTransition;
    expect(letterTransitionIcon(next)).toBe(ArrowRight);
  });

  it('рендерит панель данных письма, переключатель связей и диалоги', () => {
    const onToggleBranch = vi.fn();
    const onConfirmSpam = vi.fn();
    render(
      <>
        <LetterCardDataPane
          letter={{ id: 'l1' } as unknown as LetterDetail}
          branchOpen={false}
          onToggleBranch={onToggleBranch}
          activeFileId={null}
          onOpenAttachment={vi.fn()}
          onInvite={vi.fn()}
          onDeleteSpam={vi.fn()}
        />
        <LetterCardDialogs
          letterId="l1"
          spamOpen
          onSpamOpenChange={vi.fn()}
          onConfirmSpam={onConfirmSpam}
          inviteOpen
          onInviteOpenChange={vi.fn()}
        />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Связи/i }));
    expect(onToggleBranch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'confirm-spam' }));
    expect(onConfirmSpam).toHaveBeenCalledTimes(1);
    expect(screen.getByText('invite-open')).not.toBeNull();
  });

  it('передаёт компактный режим из панели данных в контекст бара письма (#1539)', () => {
    const { rerender } = render(
      <LetterCardDataPane
        letter={{ id: 'l1' } as unknown as LetterDetail}
        branchOpen={false}
        onToggleBranch={vi.fn()}
        activeFileId={null}
        onOpenAttachment={vi.fn()}
        onInvite={vi.fn()}
        onDeleteSpam={vi.fn()}
      />,
    );
    expect(screen.getByTestId('letter-bar-compact').textContent).toBe('false');
    rerender(
      <LetterCardDataPane
        letter={{ id: 'l1' } as unknown as LetterDetail}
        branchOpen={false}
        onToggleBranch={vi.fn()}
        activeFileId={null}
        onOpenAttachment={vi.fn()}
        compact
        onInvite={vi.fn()}
        onDeleteSpam={vi.fn()}
      />,
    );
    expect(screen.getByTestId('letter-bar-compact').textContent).toBe('true');
  });
});
