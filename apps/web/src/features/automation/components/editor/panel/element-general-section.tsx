import { ArrowRight } from 'lucide-react';
import type {
  ProcessCategory,
  TransitionDisplay,
  WorkflowDraftAction,
  WorkflowDraftDocument,
  WorkflowDraftTransition,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useRouteDocStore } from '../../../model/route-doc-store.js';
import {
  PanelField,
  Segmented,
  SwitchRow,
  focusName,
} from '../../../../../shared/ui/panel/panel-kit.js';

const ANY = 'any';
const DISPLAYS: readonly Exclude<TransitionDisplay, 'menu'>[] = ['primary', 'button'];

/**
 * Раздел «Основное» центрального окна настроек элемента маршрута (#856):
 * для действия — название, привязка к статусу, режим показа (`Главная` /
 * `Обычная`), предупреждение про пустое окно/шаги; для перехода — «Откуда →
 * Куда», название и режим показа. В блоке «Дополнительно» — редкая кнопка под
 * чертой (`display: 'menu'`) и (только для задач) смысл кнопки (`intent`).
 */
export function ElementGeneralSection({
  target,
  document: doc,
  readOnly,
  category,
  autoFocusName = false,
}: {
  target:
    | { kind: 'transition'; transition: WorkflowDraftTransition }
    | { kind: 'action'; action: WorkflowDraftAction };
  document: WorkflowDraftDocument;
  readOnly: boolean;
  category: ProcessCategory;
  /** Ставить фокус в поле названия при открытии окна создания нового действия. */
  autoFocusName?: boolean;
}) {
  const store = useRouteDocStore.getState;
  const p = ui.automation.panel;
  const stageName = (id: string | null) =>
    id === null
      ? target.kind === 'action'
        ? p.actionAtAny
        : ui.automation.anyStatus
      : (doc.stages.find((s) => s.id === id)?.name ?? '');

  const element = target.kind === 'action' ? target.action : target.transition;
  const displayValue: 'primary' | 'button' = element.display === 'primary' ? 'primary' : 'button';
  const isRare = element.display === 'menu';
  const isWorkingIntent =
    target.kind === 'action'
      ? (target.action.intent ?? 'service') === 'action'
      : target.transition.intent === 'action';

  const patchDisplay = (display: TransitionDisplay) => {
    if (target.kind === 'action') {
      if (display === 'primary') store().setActionPrimary(target.action.id);
      else store().patchAction(target.action.id, { display });
      return;
    }
    if (display === 'primary') store().setTransitionPrimary(target.transition.id);
    else store().patchTransition(target.transition.id, { display });
  };

  const patchIntent = (checked: boolean) => {
    const intent = checked ? 'action' : 'service';
    if (target.kind === 'action') store().patchAction(target.action.id, { intent });
    else store().patchTransition(target.transition.id, { intent });
  };

  const actionNeedsFormOrSteps =
    target.kind === 'action' &&
    !target.action.form.enabled &&
    target.action.rules.steps.length === 0;
  const actionWindowEmpty =
    target.kind === 'action' &&
    target.action.form.enabled &&
    target.action.form.sections.length === 0;

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {target.kind === 'action' ? (
        <>
          <PanelField label={p.actionName}>
            <Input
              key={target.action.id}
              value={target.action.name}
              maxLength={40}
              readOnly={readOnly}
              ref={autoFocusName ? focusName : undefined}
              onChange={(event) =>
                store().patchAction(target.action.id, { name: event.target.value })
              }
            />
          </PanelField>

          <PanelField label={p.actionStage}>
            <Select
              value={target.action.stageId ?? ANY}
              disabled={readOnly}
              onValueChange={(value) =>
                store().patchAction(target.action.id, { stageId: value === ANY ? null : value })
              }
            >
              <SelectTrigger
                className="w-full min-w-0 [&_[data-slot=select-value]]:block [&_[data-slot=select-value]]:truncate"
                aria-label={p.actionStage}
                title={stageName(target.action.stageId)}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="nokey">
                <SelectItem value={ANY}>{p.actionAtAny}</SelectItem>
                {doc.stages.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {target.action.stageId === null ? (
              <p className="pt-1 text-xs text-muted-foreground">{p.actionAtAnyHint}</p>
            ) : null}
          </PanelField>
        </>
      ) : (
        <>
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
            <PanelField label={ui.automation.fromStage}>
              <Select
                value={target.transition.fromStageId ?? ANY}
                disabled={readOnly}
                onValueChange={(value) =>
                  store().patchTransition(target.transition.id, {
                    fromStageId: value === ANY ? null : value,
                  })
                }
              >
                <SelectTrigger
                  className="w-full min-w-0 [&_[data-slot=select-value]]:block [&_[data-slot=select-value]]:truncate"
                  aria-label={ui.automation.fromStage}
                  title={stageName(target.transition.fromStageId)}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="nokey">
                  <SelectItem value={ANY}>{ui.automation.anyStatus}</SelectItem>
                  {doc.stages
                    .filter((s) => s.id !== target.transition.toStageId)
                    .map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </PanelField>
            <ArrowRight
              className="mb-2 size-4 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden
            />
            <PanelField label={ui.automation.toStage}>
              <Select
                value={target.transition.toStageId}
                disabled={readOnly}
                onValueChange={(value) =>
                  store().patchTransition(target.transition.id, { toStageId: value })
                }
              >
                <SelectTrigger
                  className="w-full min-w-0 [&_[data-slot=select-value]]:block [&_[data-slot=select-value]]:truncate"
                  aria-label={ui.automation.toStage}
                  title={stageName(target.transition.toStageId)}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="nokey">
                  {doc.stages
                    .filter((s) => s.id !== target.transition.fromStageId)
                    .map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </PanelField>
          </div>

          <PanelField label={ui.automation.transitionName}>
            <Input
              key={target.transition.id}
              value={target.transition.name}
              maxLength={32}
              readOnly={readOnly}
              onChange={(event) =>
                store().patchTransition(target.transition.id, { name: event.target.value })
              }
            />
          </PanelField>
        </>
      )}

      <PanelField label={p.display} hint={p.displayHints[element.display]}>
        <Segmented
          value={displayValue}
          disabled={readOnly}
          options={DISPLAYS.map((d) => ({ value: d, label: p.displaySegments[d] }))}
          onChange={patchDisplay}
        />
      </PanelField>

      {actionNeedsFormOrSteps ? (
        <p className="text-xs text-muted-foreground">{p.actionNeedsFormOrSteps}</p>
      ) : null}
      {actionWindowEmpty ? (
        <p role="alert" className="text-xs text-danger">
          {ui.automation.problems.action_window_empty}
        </p>
      ) : null}

      <div className="flex min-w-0 flex-col gap-4 border-t border-border/60 pt-4">
        <p className="text-xs font-medium text-muted-foreground">{p.advancedSection}</p>

        <SwitchRow
          title={p.rareToggle}
          hint={p.rareToggleHint}
          checked={isRare}
          disabled={readOnly}
          onChange={(checked) => patchDisplay(checked ? 'menu' : 'button')}
        />

        {category === 'task' ? (
          <SwitchRow
            title={p.intent}
            hint={isWorkingIntent ? p.intentActionHint : p.intentServiceHint}
            checked={isWorkingIntent}
            disabled={readOnly}
            onChange={patchIntent}
          />
        ) : null}
      </div>
    </div>
  );
}
