import { Loader2 } from 'lucide-react';
import type {
  ExecuteTransitionBody,
  LetterDetail,
  PressRoundView,
  WorkflowTransition,
} from '@nodus/contracts';
import { effectiveWindowSections, PRESS_WINDOW_SECTION_KINDS } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { PressRing } from '../../../../shared/ui/press-ring.js';
import { TransitionWindow } from '../../../../shared/workflow/transition-window/transition-window.js';
import { letterWindowContextOf } from '../letter-transition-runner.js';
import { ConfirmActorSection } from '../outgoing/confirm-actor-section.js';
import { OutgoingLetterDialog } from '../outgoing/outgoing-letter-dialog.js';

/** Кнопка коллективного сбора отметок (#463/#464) с кольцом прогресса «n/m». */
export function LetterPressButton({
  transition,
  round,
  main,
  pending,
  baseClassName,
  onPressImmediate,
  onOpenWindow,
}: {
  transition: WorkflowTransition;
  round: PressRoundView;
  main: boolean;
  pending: boolean;
  baseClassName: string;
  onPressImmediate: () => void;
  onOpenWindow: (transition: WorkflowTransition) => void;
}) {
  const mine = round.myEntry?.state === 'pressed';
  const canPress = round.canSubmit && !mine;
  const hasPressForm = effectiveWindowSections(transition.form, {
    validators: transition.validators,
  }).some(
    (s) =>
      s.origin === 'form' && (PRESS_WINDOW_SECTION_KINDS as readonly string[]).includes(s.kind),
  );
  return (
    <button
      type="button"
      disabled={!canPress || pending}
      aria-label={`${transition.name}: ${round.pressed} / ${round.total}`}
      title={`${transition.name}: ${round.pressed} / ${round.total}`}
      onClick={() => (hasPressForm ? onOpenWindow(transition) : onPressImmediate())}
      className={cn(
        baseClassName,
        main && canPress
          ? 'bg-primary text-primary-foreground hover:bg-primary-hover'
          : 'min-w-0 shrink text-muted-foreground hover:bg-accent hover:text-foreground',
        !canPress && 'cursor-default hover:bg-transparent',
      )}
    >
      {pending ? (
        <Loader2 className="size-4 shrink-0 animate-spin" strokeWidth={1.75} />
      ) : (
        <PressRing pressed={round.pressed} total={round.total} />
      )}
      <span className="max-w-56 min-w-0 truncate">{transition.name}</span>
      <span className="font-mono text-label-sm tabular-nums opacity-80">
        {round.pressed}/{round.total}
      </span>
    </button>
  );
}

/**
 * Модальные окна панели действий карточки письма (#464):
 * - диалог создания ответного исходящего («Ответить»);
 * - окно коллективной кнопки (`TransitionWindow variant="press"`), включая
 *   выбор способа подписи (`confirm_actor`).
 */
export function LetterActionModals({
  letter,
  replyOpen,
  onReplyOpenChange,
  onReplyCreated,
  pressOpen,
  onPressCancel,
  pressSubmitting,
  onPressSubmit,
}: {
  letter: LetterDetail;
  replyOpen: boolean;
  onReplyOpenChange: (open: boolean) => void;
  onReplyCreated: (created: LetterDetail) => void;
  pressOpen: WorkflowTransition | null;
  onPressCancel: () => void;
  pressSubmitting: boolean;
  onPressSubmit: (body: ExecuteTransitionBody) => void;
}) {
  return (
    <>
      {replyOpen ? (
        <OutgoingLetterDialog
          open={replyOpen}
          onOpenChange={onReplyOpenChange}
          replyTo={letter}
          onCreated={onReplyCreated}
        />
      ) : null}
      {pressOpen ? (
        <TransitionWindow
          open
          mode="live"
          variant="press"
          transition={pressOpen}
          context={letterWindowContextOf(letter)}
          submitting={pressSubmitting}
          onCancel={onPressCancel}
          onSubmit={onPressSubmit}
          renderSection={(section, ctl) =>
            section.kind === 'confirm_actor' ? (
              <ConfirmActorSection letter={letter} ctl={ctl} pickActor={false} />
            ) : undefined
          }
        />
      ) : null}
    </>
  );
}
