import { HelpCircle } from 'lucide-react';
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
import { Switch } from '@nodus/ui/components/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';

import { useRouteDocStore } from '../../../model/route-doc-store.js';
import { PanelField, Segmented, focusName } from '../../../../../shared/ui/panel/panel-kit.js';

const ANY = 'any';
const DISPLAYS: readonly Exclude<TransitionDisplay, 'menu'>[] = ['primary', 'button'];

/** Компактная иконка-подсказка со строгим тултипом вместо полотна текста. */
function InfoTip({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={text}
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <HelpCircle className="size-3.5" strokeWidth={1.75} aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs text-xs">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Раздел «Основное» центрального окна настроек элемента маршрута (#856):
 * строгая ограниченная ширина формы (`max-w-md`), компактный переключатель
 * `Главная / Обычная` по ширине содержимого (`layout="grid"`), вертикальные
 * списки «Откуда» / «Куда» без обрезания названий. Для задач дополнительно
 * доступен тумблер «Рабочая кнопка» с тултипом.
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
  const isWorkingIntent =
    target.kind === 'action'
      ? (target.action.intent ?? 'service') === 'action'
      : target.transition.intent === 'action';

  const patchDisplay = (display: 'primary' | 'button') => {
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
    <div className="flex min-w-0 max-w-md flex-col gap-5">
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

          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
              <span>{p.actionStage}</span>
              {target.action.stageId === null ? <InfoTip text={p.actionAtAnyHint} /> : null}
            </span>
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
          </div>
        </>
      ) : (
        <>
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

      <PanelField label={p.display}>
        <Segmented
          layout="grid"
          className="[&_button]:px-4"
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

      {category === 'task' ? (
        <div className="flex min-w-0 items-center justify-between gap-3 border-t border-border/60 pt-4">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-sm">
            <span>{p.intent}</span>
            <InfoTip text={isWorkingIntent ? p.intentActionHint : p.intentServiceHint} />
          </span>
          <Switch
            aria-label={p.intent}
            checked={isWorkingIntent}
            disabled={readOnly}
            onCheckedChange={patchIntent}
          />
        </div>
      ) : null}
    </div>
  );
}
