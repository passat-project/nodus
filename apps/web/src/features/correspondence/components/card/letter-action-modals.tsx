import { useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Loader2,
  Lock,
  MoreHorizontal,
  Trash2,
  UserPlus,
  Stamp,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type {
  ExecuteTransitionBody,
  LetterDetail,
  PressRoundView,
  WorkflowAction,
  WorkflowTransition,
} from '@nodus/contracts';
import {
  effectiveWindowSections,
  isFinalState,
  PRESS_WINDOW_SECTION_KINDS,
  ui,
} from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { PressRing } from '../../../../shared/ui/press-ring.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { TransitionWindow } from '../../../../shared/workflow/transition-window/transition-window.js';
import { letterWindowContextOf } from '../letter-transition-runner.js';
import { ConfirmActorSection } from '../outgoing/confirm-actor-section.js';
import { OutgoingLetterDialog } from '../outgoing/outgoing-letter-dialog.js';
import { letterExternalBlockers } from './letter-transition-button.js';
import { MobileLetterMoreSheet } from './mobile-letter-more-sheet.js';

/** Проверяет, является ли переход регистрацией письма. */
export const isLetterRegistration = (t: WorkflowTransition): boolean =>
  t.form?.sections.some((section) => section.kind === 'registration') ?? false;

/** Иконка кнопки письма: регистрация — штамп, в закрытие — крестик/галка, дальше по маршруту — стрелка. */
export function letterTransitionIcon(t: WorkflowTransition): LucideIcon {
  if (isLetterRegistration(t)) return Stamp;
  if (isFinalState(t.toStageState)) return t.toStageOutcome === 'success' ? Check : X;
  return ArrowRight;
}

/** Признак внешнего блокера на переходе письма (#1453). */
export const isLetterTransitionDimmed = (t: WorkflowTransition): boolean =>
  letterExternalBlockers(t.blockedBy).length > 0;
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
          ? 'bg-primary text-primary-foreground hover:bg-primary-hover max-md:h-11 max-md:flex-1 max-md:justify-center max-md:rounded-xl'
          : 'min-w-0 shrink text-muted-foreground hover:bg-accent hover:text-foreground',
        !canPress && 'cursor-default hover:bg-transparent',
      )}
    >
      {pending ? (
        <Loader2 className="size-4 shrink-0 animate-spin" strokeWidth={1.75} />
      ) : (
        <PressRing pressed={round.pressed} total={round.total} />
      )}
      <span className="min-w-0 truncate md:max-w-56">{transition.name}</span>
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
  const { data: customFieldDefinitions = [] } = useCustomFieldDefinitions('letter');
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
          context={letterWindowContextOf(letter, customFieldDefinitions)}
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

/** Порог ширины бара карточки (px), ниже которого вторичные кнопки уходят в меню «⋯». */
const NARROW_BAR_PX = 580;

/**
 * Меню «Ещё ⋯» нижнего бара карточки письма (#465):
 * - всегда держит редкие пункты (`menu`), приглашение в обсуждение и удаление спама;
 * - на узкой левой колонке (`< 580px`) дополнительно вмещает вторичные переходы
 *   (`visible`) и действия (`slotActions`) с полными русскими подписями.
 *   Ширина измеряется по родителю триггера при открытии, т.к. DropdownMenuContent
 *   рендерится в портале `document.body` вне `@container`.
 */
export function LetterActionMoreMenu({
  visible,
  slotActions,
  menu,
  canInvite,
  canDeleteSpam,
  autoFitWidth = false,
  baseClassName,
  iconOf,
  onSelectTransition,
  onSelectAction,
  onInvite,
  onDeleteSpam,
}: {
  visible: readonly WorkflowTransition[];
  slotActions: readonly WorkflowAction[];
  menu: readonly WorkflowTransition[];
  canInvite: boolean;
  canDeleteSpam: boolean;
  /** При автоподборе ширины скрывать лишний триггер `⋯`, если все кнопки уже на панели. */
  autoFitWidth?: boolean;
  baseClassName: string;
  iconOf: (transition: WorkflowTransition) => LucideIcon;
  onSelectTransition: (transition: WorkflowTransition) => void;
  onSelectAction: (action: WorkflowAction) => void;
  onInvite: () => void;
  onDeleteSpam: () => void;
}) {
  const isMobile = useIsMobile();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [isNarrow, setIsNarrow] = useState(false);
  const hasAlwaysMenu = menu.length > 0 || canDeleteSpam || canInvite;
  const hasOverflowMenu = visible.length > 0 || slotActions.length > 0;
  if (!hasAlwaysMenu && (!hasOverflowMenu || autoFitWidth)) return null;

  if (isMobile) {
    return (
      <MobileLetterMoreSheet
        visible={visible}
        slotActions={slotActions}
        menu={menu}
        canInvite={canInvite}
        canDeleteSpam={canDeleteSpam}
        iconOf={iconOf}
        onSelectTransition={onSelectTransition}
        onSelectAction={onSelectAction}
        onInvite={onInvite}
        onDeleteSpam={onDeleteSpam}
      />
    );
  }

  const showOverflow = isNarrow && hasOverflowMenu;

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) {
          const width = triggerRef.current?.parentElement?.clientWidth ?? 0;
          setIsNarrow(width > 0 && width < NARROW_BAR_PX);
        }
      }}
    >
      <DropdownMenuTrigger
        ref={triggerRef}
        aria-label={ui.letters.pipeline.more}
        title={ui.letters.pipeline.more}
        className={cn(
          baseClassName,
          'px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground',
          !hasAlwaysMenu && '@min-[580px]:hidden',
        )}
      >
        <MoreHorizontal className="size-4" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-max min-w-44">
        {showOverflow
          ? visible.map((t) => {
              const external = letterExternalBlockers(t.blockedBy);
              const Icon = external.length > 0 ? Lock : iconOf(t);
              return (
                <DropdownMenuItem
                  key={`narrow-${t.id}`}
                  title={t.toStageName}
                  onSelect={() => onSelectTransition(t)}
                >
                  <Icon className="size-3.5" />
                  {t.name}
                </DropdownMenuItem>
              );
            })
          : null}
        {showOverflow
          ? slotActions.map((action) => {
              const external = letterExternalBlockers(action.blockedBy);
              const Icon = external.length > 0 ? Lock : Zap;
              return (
                <DropdownMenuItem
                  key={`narrow-action-${action.id}`}
                  title={action.name}
                  onSelect={() => onSelectAction(action)}
                >
                  <Icon className="size-3.5" />
                  {action.name}
                </DropdownMenuItem>
              );
            })
          : null}
        {showOverflow && hasAlwaysMenu ? <DropdownMenuSeparator /> : null}
        {menu.map((t) => {
          const blocked = letterExternalBlockers(t.blockedBy).length > 0;
          return (
            <DropdownMenuItem
              key={t.id}
              title={t.toStageName}
              onSelect={() => onSelectTransition(t)}
            >
              {blocked ? <Lock className="size-3.5 text-muted-foreground" /> : null}
              {t.name}
            </DropdownMenuItem>
          );
        })}
        {canInvite ? (
          <>
            {menu.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem onSelect={onInvite}>
              <UserPlus className="size-3.5" />
              {ui.letters.card.invite}
            </DropdownMenuItem>
          </>
        ) : null}
        {canDeleteSpam ? (
          <>
            {menu.length > 0 || canInvite ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem variant="destructive" onSelect={onDeleteSpam}>
              <Trash2 className="size-3.5" />
              {ui.letters.pipeline.deleteSpam}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
