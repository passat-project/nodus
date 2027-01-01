import { useState } from 'react';
import { Zap } from 'lucide-react';
import type { TaskDetail, WorkflowAction, WorkflowTransition } from '@nodus/contracts';
import { isFinalState, splitTransitionBlockers, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { gateReasonsText, useWorkflowTransitions } from '../api/transitions-api.js';
import { useSubmitPress, useWithdrawPress } from '../api/press-api.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { groupProcessButtons } from '../../../shared/workflow/process-buttons.js';
import { transitionIconFor } from '../../../shared/workflow/transition-icon.js';
import type { ProcessSlotItem } from '../../../shared/workflow/process-button-slot.js';
import { PressAnalyticsDialog, PressSubmitDialog, pressHasWindow } from './task-press-dialogs.js';
import { TaskPressButton, TaskPressStatus } from './task-press-button.js';
import { pressFirst, withdrawItemOf } from './task-press-withdraw.js';
import { PressRing } from './task-press.js';
import { DesktopTaskActionBar, MobileTaskActionBar } from './mobile-task-action-bar.js';
import { useActionRunner } from './task-action-runner.js';
import { TaskTimerButton } from './task-time.js';
import { useTransitionRunner } from './task-transition-dialog.js';

export { TaskStageField } from './task-stage-field.js';

/** Иконка кнопки — по этапу цели (#378): делегирует в общий `transitionIconFor`. */
export const transitionIcon = (t: WorkflowTransition) =>
  transitionIconFor(t.toStageState, t.toStageOutcome);

/**
 * Панель процесса — замоноличенный нижний бар карточки (модель Битрикса):
 * кнопки = переходы маршрута типа (ADR-0020) с показом `display` и действия
 * без смены статуса (#633). Заблокированная гейтом кнопка видна приглушённой,
 * клик — диалог причин и выходов; в правом конце — таймер учёта времени.
 * Личная колонка «Моего плана» здесь не показывается (только DnD на доске).
 *
 * ТРИ СЛОТА — закон (решение владельца 16.11.2026): главная →
 * второстепенные → действия, меню «⋯» в панели нет вообще.
 * - один элемент в слоте — обычная кнопка без стрелки; несколько — первая
 *   нажимается сразу, рядом стрелка вверх открывает список остальных;
 * - показ `menu` у перехода и у действия = «в конце списка»: пункт уходит под
 *   разделитель, значение `display` в данных не меняется (маршруты не
 *   мигрируются), панель это рисует в `ProcessButtonSlot`;
 * - главная одна: переход сильнее; если переходов нет — главным становится
 *   первое действие (как было в #742);
 * - заблокированный пункт в выпадающем списке помечен замочком слева,
 *   а полная причина показывается в Tooltip при наведении (#2089).
 * Коллективное нажатие (#707) — ЭТО ПЕРЕХОД: отдельного слота нет, кнопка
 * живёт в слоте второстепенных и не прячется в список (кольцо прогресса
 * обязано быть видно без клика).
 */
export function TaskActionBar({
  task,
  showTime = true,
  onOpenSubtask,
}: {
  task: TaskDetail;
  showTime?: boolean;
  onOpenSubtask?: (id: string) => void;
}) {
  const isMobile = useIsMobile();
  const { data: transitions } = useWorkflowTransitions(task.id);
  const runner = useTransitionRunner(task, onOpenSubtask);
  const actionRunner = useActionRunner(task);
  const submitPress = useSubmitPress(task.id);
  const withdrawPress = useWithdrawPress(task.id);
  const [pressOpen, setPressOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const press = task.press;
  const pressedParticipants = press
    ? press.entries.filter((entry) => entry.state === 'pressed')
    : [];
  const pressTransition = press
    ? (transitions?.find((t) => t.id === press.transitionId) ?? null)
    : null;

  const barCls = cn(
    'flex w-full min-w-0 items-center gap-1.5',
    isMobile ? 'flex-wrap' : 'flex-nowrap',
  );
  if (!transitions) {
    // На мобильном таймер вынесен во вкладку «Таймер», поэтому при загрузке
    // переходов не мигаем десктопной кнопкой таймера в нижнем баре.
    if (isMobile) return <span data-mobile-action-empty="" className="hidden" />;
    return (
      <div className={barCls}>
        <span data-bar-spacer="" className="ml-auto" />
        {showTime ? <TaskTimerButton task={task} /> : null}
      </div>
    );
  }

  // Окно сбора — окно самой кнопки (#496): есть разделы — показываем его,
  // нет — нажатие сразу записывает отметку без пустого диалога.
  const openPress = () => {
    // Снимок окна раунда — источник истины: правка окна кнопки посреди
    // раунда не должна ломать сдачу (личные разделы проверяются по нему).
    const snapshot = pressTransition && press ? { ...pressTransition, form: press.form } : null;
    if (snapshot && pressHasWindow(snapshot)) setPressOpen(true);
    else submitPress.mutate({});
  };

  const { primary, visible, menu } = groupProcessButtons(transitions);
  // Три слота (решение 16.11.2026): главная → второстепенные → действия.
  // «В меню» у перехода и у действия = «в конце списка»: значение `display`
  // в данных не меняется, опубликованные маршруты не мигрируются.
  const orderedTransitions = [...visible, ...menu];
  // Коллективная кнопка никогда не прячется в список — она первая в слоте.
  const secondary =
    press && press.canSubmit
      ? pressFirst(orderedTransitions, press.transitionId)
      : orderedTransitions;
  // После сдачи отзыв — отдельный элемент панели, а не пункт меню.
  const withdrawItem = withdrawItemOf(press, withdrawPress.isPending, () => withdrawPress.mutate());
  // В слоте действий обычные кнопки первыми, «в конце списка» — последними.
  const orderedActions = [
    ...actionRunner.actions.filter((action) => action.display !== 'menu'),
    ...actionRunner.actions.filter((action) => action.display === 'menu'),
  ];
  // Главная одна: переход сильнее; без переходов — первое действие.
  const mainAction = !primary && secondary.length === 0 ? (orderedActions[0] ?? null) : null;
  const slotActions = mainAction
    ? orderedActions.filter((action) => action.id !== mainAction.id)
    : orderedActions;

  const actionItem = (action: WorkflowAction): ProcessSlotItem => {
    const { external } = splitTransitionBlockers(action.blockedBy, task.access);
    const blocked = external.length > 0;
    return {
      id: action.id,
      name: action.name,
      icon: <Zap className="size-4 shrink-0" strokeWidth={1.75} />,
      blocked,
      ...(blocked
        ? { blockedText: `${ui.tasks.processBlockedMissing} ${gateReasonsText(external)}` }
        : {}),
      running: actionRunner.runningId === action.id,
      title: action.form ? `${action.name} — ${ui.tasks.actionOpensWindow}` : action.name,
      rare: action.display === 'menu',
      onSelect: () => actionRunner.run(action),
    };
  };

  const transitionItem = (t: WorkflowTransition, main = false): ProcessSlotItem | null => {
    // Коллективной считается только кнопка с НЕЗАВЕРШЁННЫМ сбором: если кворум
    // закрылся, но автопереход откатился по гейту (SAVEPOINT), возвращаем
    // обычную кнопку перехода, чтобы задача не застряла без действий.
    const isPress = Boolean(press && !press.completed && press.transitionId === t.id);
    // Коллективная кнопка: уже нажавшему показываем отзыв, остальным —
    // прогресс в чипе «Статусы участников».
    if (isPress && press) {
      if (press.canSubmit) {
        return {
          id: t.id,
          name: t.name,
          icon: <PressRing pressed={press.pressed} total={press.total} />,
          pressNode: (
            <TaskPressButton
              name={t.name}
              pressed={press.pressed}
              total={press.total}
              participants={pressedParticipants}
              main={main}
              onPress={openPress}
              onOpenStatuses={() => setAnalyticsOpen(true)}
            />
          ),
          title: t.name,
          onSelect: openPress,
        };
      }
      return null;
    }
    // Внешними считаются только блокеры, которые текущий актор не может закрыть в окне (#1441).
    const { external } = splitTransitionBlockers(t.blockedBy, task.access);
    const blocked = external.length > 0;
    const Icon = transitionIcon(t);
    return {
      id: t.id,
      name: t.name,
      icon: <Icon className="size-4 shrink-0" strokeWidth={1.75} />,
      blocked,
      ...(blocked
        ? { blockedText: `${ui.tasks.processBlockedMissing} ${gateReasonsText(external)}` }
        : {}),
      running: runner.runningId === t.id,
      title: `${t.name}: ${t.toStageName}`,
      rare: t.display === 'menu',
      onSelect: () => runner.run(t),
    };
  };

  const closed = isFinalState(task.stage.systemState);
  const cancelled = closed && task.stage.outcome === 'cancelled';
  const rejected = closed && task.stage.outcome === 'rejected';
  const negative = cancelled || rejected;
  const primaryItem = primary ? transitionItem(primary, true) : null;
  const secondaryItems = secondary
    .map((t) => transitionItem(t))
    .filter((item): item is ProcessSlotItem => item !== null);
  const mainSlot = primaryItem ?? (mainAction ? actionItem(mainAction) : null);
  const pressStatusNode =
    press && !press.canSubmit ? (
      <TaskPressStatus
        pressed={press.pressed}
        total={press.total}
        participants={pressedParticipants}
        onOpenStatuses={() => setAnalyticsOpen(true)}
      />
    ) : null;

  return (
    <div className={barCls}>
      {runner.dialog}
      {actionRunner.dialog}
      {press ? (
        <>
          {pressTransition ? (
            <PressSubmitDialog
              task={task}
              transition={{ ...pressTransition, form: press.form }}
              open={pressOpen}
              onClose={() => setPressOpen(false)}
            />
          ) : null}
          <PressAnalyticsDialog
            taskId={task.id}
            press={press}
            open={analyticsOpen}
            onClose={() => setAnalyticsOpen(false)}
          />
        </>
      ) : null}
      {isMobile ? (
        <MobileTaskActionBar
          task={task}
          closed={closed}
          negative={negative}
          primaryItem={mainSlot}
          extraItems={[
            ...(withdrawItem ? [withdrawItem] : []),
            ...secondaryItems,
            ...slotActions.map(actionItem),
          ]}
          showTime={showTime}
          pressStatusNode={pressStatusNode}
        />
      ) : (
        <DesktopTaskActionBar
          task={task}
          closed={closed}
          negative={negative}
          primaryItem={primaryItem}
          mainActionItem={mainAction ? actionItem(mainAction) : null}
          withdrawItem={withdrawItem}
          secondaryItems={secondaryItems}
          actionItems={slotActions.map(actionItem)}
          pressStatusNode={pressStatusNode}
          showTime={showTime}
        />
      )}
    </div>
  );
}
