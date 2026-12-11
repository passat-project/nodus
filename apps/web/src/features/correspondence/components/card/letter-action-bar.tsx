import { ArrowRight, Check, Loader2, Reply, Stamp, X, Zap, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { LetterDetail, WorkflowTransition } from '@nodus/contracts';
import {
  effectiveWindowSections,
  ErrorCode,
  errorMessages,
  isFinalState,
  PRESS_WINDOW_SECTION_KINDS,
  ui,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { ApiError } from '../../../../shared/api-client.js';
import { lettersKeys } from '../../../../shared/api/letters-keys.js';
import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { gateReasonsText } from '../../../../shared/tasks/transition-error.js';
import { stageTone } from '../../../../shared/ui/board/stage-tone.js';
import {
  processSlotLabels,
  ProcessButtonSlot,
  type ProcessSlotItem,
} from '../../../../shared/workflow/process-button-slot.js';
import { groupProcessButtons } from '../../../../shared/workflow/process-buttons.js';
import { alreadyRegisteredNumber, registrationIssueOf } from '../../api/letters-cache.js';
import { useExecuteLetterTransition, useSubmitLetterPress } from '../../api/letters-mutations.js';
import { useLetterTransitions, useReceiptMethods } from '../../api/letters-queries.js';
import { isAssignmentAction } from '../../lib/assignment-action.js';
import { letterRegistrationInput } from '../../lib/registration-draft.js';
import { useLetterActionRunner } from '../letter-action-runner.js';
import { useLetterTransitionRunner } from '../letter-transition-runner.js';
import {
  LetterActionModals,
  LetterActionMoreMenu,
  LetterPressButton,
} from './letter-action-modals.js';

/* Кнопки бара — одной высоты h-8 (канон панели процесса задачи); важность —
 * заливкой: главная одна, видимые по порядку, «Ещё ⋯» — меню. */
const btn =
  'inline-flex h-8 shrink-0 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors disabled:opacity-40';

const isRegistration = (t: WorkflowTransition) =>
  t.form?.sections.some((section) => section.kind === 'registration') ?? false;

/** Иконка кнопки письма: регистрация — штамп, в закрытие — крестик/галка,
 *  дальше по маршруту — стрелка. */
function transitionIcon(t: WorkflowTransition): LucideIcon {
  if (isRegistration(t)) return Stamp;
  if (isFinalState(t.toStageState)) return t.toStageOutcome === 'success' ? Check : X;
  return ArrowRight;
}

/** 422 прямой регистрации — молча уходим в окно: оно и есть контроль
 * пропусков, сырую ошибку не показываем. */
const isValidationRefusal = (error: unknown) =>
  registrationIssueOf(error) !== null || (error instanceof ApiError && error.status === 422);

/**
 * Нижний бар карточки письма (h-16, замоноличен; #55, U7; редизайн #56):
 * кнопки маршрута типа письма. «Зарегистрировать» у нового письма, когда
 * все обязательные поля заполнены по месту в карточке, идёт НАПРЯМУЮ —
 * номер присваивается сразу, без окна; что-то пусто или сервер отказал
 * 422 — окно (контроль пропусков). У зарегистрированного — переходы по
 * маршруту; закрытое письмо — чип итога. В «Ещё» — пункты меню, «Пригласить
 * в обсуждение» (канцелярия) и «Удалить как спам» (новое). Справа —
 * «Присоединиться» / «Начать обсуждение» (незарегистрированное, канцелярия),
 * пока сотрудник не в чате письма.
 */
export function LetterActionBar({
  letter,
  onInvite,
  onDeleteSpam,
  autoFitWidth = false,
}: {
  letter: LetterDetail;
  onInvite: () => void;
  onDeleteSpam: () => void;
  /** Когда true (ширина не задана пользователем вручную), все кнопки видны для автоподбора ширины панели. */
  autoFitWidth?: boolean;
}) {
  const isMobile = useIsMobile();
  const { data: transitions } = useLetterTransitions(letter.id);
  const runner = useLetterTransitionRunner(letter);
  const actionRunner = useLetterActionRunner(letter);
  const submitPress = useSubmitLetterPress();
  const execute = useExecuteLetterTransition();
  const { data: methods = [] } = useReceiptMethods();
  const queryClient = useQueryClient();
  const openCard = useOpenCard();
  const [directId, setDirectId] = useState<string | null>(null);
  const [replyOpen, setReplyOpen] = useState(false);
  const [pressOpen, setPressOpen] = useState<WorkflowTransition | null>(null);
  const closed = isFinalState(letter.stage.systemState);
  const { primary, visible, menu } = groupProcessButtons(transitions ?? []);
  // Действия (#633, аудит В1): обычные первыми, показ `menu` — в конце слота.
  // «+ Поручение» (#463) живёт строкой блока «Поручения», не в баре.
  const barActions = actionRunner.actions.filter((action) => !isAssignmentAction(action));
  const orderedActions = [
    ...barActions.filter((action) => action.display !== 'menu'),
    ...barActions.filter((action) => action.display === 'menu'),
  ];
  const mainAction = !primary && visible.length === 0 ? (orderedActions[0] ?? null) : null;
  const slotActions = mainAction
    ? orderedActions.filter((action) => action.id !== mainAction.id)
    : orderedActions;
  const actionItem = (action: (typeof orderedActions)[number]): ProcessSlotItem => {
    const blocked = action.blockedBy.length > 0;
    return {
      id: action.id,
      name: action.name,
      icon: <Zap className="size-4 shrink-0" strokeWidth={1.75} />,
      blocked,
      ...(blocked
        ? { blockedText: `${ui.tasks.processBlockedMissing} ${gateReasonsText(action.blockedBy)}` }
        : {}),
      running: actionRunner.runningId === action.id,
      title: action.name,
      rare: action.display === 'menu',
      onSelect: () => actionRunner.run(action),
    };
  };
  const canInvite = letter.access.canInvite ?? letter.access.canEdit;

  /** Регистрация из карточки-формы (редизайн #56): обязательное заполнено —
   *  ввод собирается из самого письма, окно не нужно. */
  function runRegistration(t: WorkflowTransition) {
    if (execute.isPending || runner.isPending) return;
    const input = letterRegistrationInput(letter, methods);
    if (!input) {
      runner.run(t);
      return;
    }
    setDirectId(t.id);
    execute.mutate(
      {
        letterId: letter.id,
        transition: t,
        body: { form: { registration: input } },
        wasUnregistered: true,
      },
      {
        onSuccess: () => {
          setDirectId(null);
        },
        onError: (error) => {
          setDirectId(null);
          if (isValidationRefusal(error)) {
            runner.run(t);
            return;
          }
          if (alreadyRegisteredNumber(error) !== null) {
            toast.error(errorMessages[ErrorCode.LETTER_ALREADY_REGISTERED]);
            // Коллега зарегистрировал письмо первым — карточка обновится.
            void queryClient.invalidateQueries({ queryKey: lettersKeys.detail(letter.id) });
            void queryClient.invalidateQueries({ queryKey: lettersKeys.transitions(letter.id) });
          }
          // Прочие ошибки тостит сам useExecuteLetterTransition.
        },
      },
    );
  }

  /** Запуск перехода из шторки/меню с поддержкой коллективного голосования и прямой регистрации. */
  function selectTransition(t: WorkflowTransition) {
    const round =
      letter.press && !letter.press.completed && letter.press.transitionId === t.id
        ? letter.press
        : null;
    if (round) {
      const mine = round.myEntry?.state === 'pressed';
      if (!round.canSubmit || mine || submitPress.isPending) return;
      const hasPressForm = effectiveWindowSections(t.form, {
        validators: t.validators,
      }).some(
        (s) =>
          s.origin === 'form' && (PRESS_WINDOW_SECTION_KINDS as readonly string[]).includes(s.kind),
      );
      if (hasPressForm) setPressOpen(t);
      else submitPress.mutate({ letterId: letter.id });
      return;
    }
    if (isRegistration(t)) runRegistration(t);
    else runner.run(t);
  }

  const renderButton = (t: WorkflowTransition, main: boolean) => {
    // После завершения раунда (`completed: true`), если автопереход откатился
    // по гейту, показываем обычный переход, чтобы письмо не застряло на disabled-кнопке.
    const round =
      letter.press && !letter.press.completed && letter.press.transitionId === t.id
        ? letter.press
        : null;
    if (round) {
      return (
        <LetterPressButton
          key={t.id}
          transition={t}
          round={round}
          main={main}
          pending={submitPress.isPending}
          baseClassName={btn}
          onPressImmediate={() => submitPress.mutate({ letterId: letter.id })}
          onOpenWindow={setPressOpen}
        />
      );
    }
    const running = runner.runningId === t.id || directId === t.id;
    const Icon = running ? Loader2 : transitionIcon(t);
    return (
      <button
        key={t.id}
        type="button"
        aria-busy={running || undefined}
        aria-label={t.name}
        title={`${t.name}: ${t.toStageName}`}
        onClick={() => (isRegistration(t) ? runRegistration(t) : runner.run(t))}
        className={cn(
          btn,
          main
            ? cn(
                'min-w-0 bg-primary text-primary-foreground hover:bg-primary-hover',
                isMobile && 'h-11 flex-1 justify-center rounded-xl',
              )
            : cn(
                'min-w-0 shrink text-muted-foreground hover:bg-accent hover:text-foreground',
                !autoFitWidth && '@max-[580px]:hidden',
              ),
          dimmed(t) && 'opacity-50',
        )}
      >
        <Icon className={cn('size-4 shrink-0', running && 'animate-spin')} strokeWidth={1.75} />
        {/* max-w-56: «Закрыть без регистрации» (самая длинная подпись маршрута)
            влезает целиком; при узкой левой зоне (@max-[580px]) вторичные кнопки
            переезжают в меню «⋯» с полными названиями вместо безымянных стрелок. */}
        <span className={cn('min-w-0 truncate', !isMobile && 'max-w-56')}>{t.name}</span>
      </button>
    );
  };

  return (
    // gap-1: при типовой ширине левой зоны (1600px экрана) в бар влезают все
    // подписи маршрута без обрезки — замер живого DOM (#56 редизайн).
    <div className={cn('flex w-full min-w-0 items-center', isMobile ? 'gap-2' : 'gap-1')}>
      {runner.dialog}
      {closed ? (
        <span
          className={cn(
            'inline-flex min-w-0 shrink-0 items-center gap-2 rounded-md border px-3 text-sm font-medium',
            isMobile ? 'h-11 flex-1 justify-center rounded-xl' : 'h-8',
            stageTone[letter.stage.color].chip,
          )}
        >
          {letter.stage.outcome === 'success' ? (
            <Check className="size-4 shrink-0" strokeWidth={2} />
          ) : (
            <X className="size-4 shrink-0" strokeWidth={2} />
          )}
          <span className="truncate">{letter.stage.name}</span>
        </span>
      ) : null}
      {primary ? renderButton(primary, true) : null}
      {visible.map((t) => renderButton(t, false))}
      {/* Действия письма без смены статуса (#633, аудит В1): слот панели,
          одно — кнопкой, два и больше — первая сразу, остальные по стрелке. */}
      {actionRunner.dialog}
      {mainAction ? (
        <ProcessButtonSlot items={[actionItem(mainAction)]} main slotLabel={mainAction.name} />
      ) : null}
      {slotActions.length > 0 ? (
        <span className={cn('inline-flex shrink-0', !autoFitWidth && '@max-[580px]:hidden')}>
          <ProcessButtonSlot
            items={slotActions.map(actionItem)}
            slotLabel={processSlotLabels.actions}
          />
        </span>
      ) : null}
      <LetterActionMoreMenu
        visible={visible}
        slotActions={slotActions}
        menu={menu}
        canInvite={canInvite}
        canDeleteSpam={letter.access.canDeleteSpam}
        autoFitWidth={autoFitWidth}
        baseClassName={btn}
        iconOf={transitionIcon}
        onSelectTransition={selectTransition}
        onSelectAction={(action) => actionRunner.run(action)}
        onInvite={onInvite}
        onDeleteSpam={onDeleteSpam}
      />
      {!isMobile ? <span data-bar-spacer="" className="ml-auto" /> : null}
      {letter.access.canReply ? (
        <button
          type="button"
          onClick={() => setReplyOpen(true)}
          title={ui.letters.outgoing.replyButton}
          className={cn(
            btn,
            isMobile
              ? 'size-11 justify-center rounded-xl border border-border px-0 text-foreground active:bg-accent'
              : cn(
                  'border border-border text-foreground hover:bg-accent',
                  !autoFitWidth && '@max-[580px]:px-2',
                ),
          )}
        >
          <Reply className="size-4 shrink-0" strokeWidth={1.75} />
          {!isMobile ? (
            <span className={!autoFitWidth ? '@max-[640px]:hidden' : undefined}>
              {ui.letters.outgoing.replyButton}
            </span>
          ) : null}
        </button>
      ) : null}
      <LetterActionModals
        letter={letter}
        replyOpen={replyOpen}
        onReplyOpenChange={setReplyOpen}
        onReplyCreated={(created) => openCard({ kind: 'letter', id: created.id })}
        pressOpen={pressOpen}
        onPressCancel={() => setPressOpen(null)}
        pressSubmitting={submitPress.isPending}
        onPressSubmit={(body) =>
          submitPress.mutate(
            { letterId: letter.id, body: body.form ?? {} },
            { onSuccess: () => setPressOpen(null) },
          )
        }
      />
    </div>
  );
}

/** Кнопка тусклая, только если её не разблокирует её же окно (#463): «не
 *  заполнены поля» окно дозаполняет — такие кнопки выглядят обычными
 *  (вердикт владельца 07.12: тусклые кнопки читались как «не нажимать»). */
function dimmed(t: WorkflowTransition): boolean {
  if (t.blockedBy.length === 0) return false;
  const windowFixes = t.form !== null && t.blockedBy.every((r) => r.kind === 'fields_required');
  return !windowFixes;
}
