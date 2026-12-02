import type {
  ProcessCategory,
  TransitionDisplay,
  WorkflowDraftAction,
  WorkflowDraftDocument,
  WorkflowTransitionIntent,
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
  PanelDanger,
  PanelField,
  SectionLink,
  Segmented,
  focusName,
} from '../../../../../shared/ui/panel/panel-kit.js';
import { stepsSummary, type SettingsSection } from './element-settings-sections.js';
import {
  checksSummary,
  rolesSummary,
  showConditionsSummary,
  windowSummary,
} from './transition-panel.js';

const ANY = 'any';
const DISPLAYS: readonly TransitionDisplay[] = ['primary', 'button', 'menu'];
const INTENTS: readonly WorkflowTransitionIntent[] = ['action', 'service'];

/**
 * Панель действия (#633) — кнопка маршрута без смены статуса. Та же
 * грамматика, что у кнопки-перехода: где показывается, название, показ,
 * разделы «Кто видит», «Окно действия», шаги (каталог — отдельная задача),
 * удаление. «Куда» здесь нет: статус не меняется.
 */
export function ActionPanel({
  action,
  document: doc,
  readOnly,
  category = 'task',
  autoFocusName,
  onOpenSection,
}: {
  action: WorkflowDraftAction;
  document: WorkflowDraftDocument;
  readOnly: boolean;
  category?: ProcessCategory;
  autoFocusName: boolean;
  /** Строка раздела открывает окно настроек действия на разделе (#1076). */
  onOpenSection: (section: SettingsSection) => void;
}) {
  const store = useRouteDocStore.getState;
  const patch = (value: Partial<Omit<WorkflowDraftAction, 'id' | 'sortOrder'>>) =>
    store().patchAction(action.id, value);
  const stageName = (id: string | null) =>
    id === null
      ? ui.automation.panel.actionAtAny
      : (doc.stages.find((s) => s.id === id)?.name ?? '');
  const needsWindowOrSteps = !action.form.enabled && action.rules.steps.length === 0;
  // Окно включено, а разделов нет: окно откроется пустым и каждое нажатие
  // штампует запись в журнал — публикация будет отклонена сервером. Подсказка
  // видна в панели, кнопка «Опубликовать» уже заблокирована ошибкой чипа.
  const windowWithoutSections = action.form.enabled && action.form.sections.length === 0;

  return (
    <>
      <PanelField label={ui.automation.panel.actionStage}>
        <Select
          value={action.stageId ?? ANY}
          disabled={readOnly}
          onValueChange={(value) => patch({ stageId: value === ANY ? null : value })}
        >
          <SelectTrigger
            className="w-full min-w-0 [&_[data-slot=select-value]]:block [&_[data-slot=select-value]]:truncate"
            aria-label={ui.automation.panel.actionStage}
            title={stageName(action.stageId)}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            <SelectItem value={ANY}>{ui.automation.panel.actionAtAny}</SelectItem>
            {doc.stages.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {action.stageId === null ? (
          // Решение владельца 16.11: «в любом статусе» — во всех, кроме
          // завершённых и отменённых. В закрытой записи действие работает,
          // только если поставлено на этот статус явно.
          <p className="pt-1 text-xs text-muted-foreground">
            {ui.automation.panel.actionAtAnyHint}
          </p>
        ) : null}
      </PanelField>

      <PanelField label={ui.automation.panel.actionName}>
        <Input
          key={action.id}
          value={action.name}
          maxLength={40}
          readOnly={readOnly}
          ref={autoFocusName ? focusName : undefined}
          onChange={(event) => patch({ name: event.target.value })}
        />
      </PanelField>

      <PanelField
        label={ui.automation.panel.display}
        hint={ui.automation.panel.displayHints[action.display]}
      >
        <Segmented
          value={action.display}
          disabled={readOnly}
          options={DISPLAYS.map((d) => ({
            value: d,
            label: ui.automation.panel.displaySegments[d],
          }))}
          onChange={(display) =>
            display === 'primary' ? store().setActionPrimary(action.id) : patch({ display })
          }
        />
      </PanelField>

      <PanelField
        label={ui.automation.panel.intent}
        hint={
          (action.intent ?? 'service') === 'action'
            ? ui.automation.panel.intentActionHint
            : ui.automation.panel.intentServiceHint
        }
      >
        <Segmented
          value={action.intent ?? 'service'}
          disabled={readOnly}
          options={INTENTS.map((intent) => ({
            value: intent,
            label: ui.automation.panel.intentSegments[intent],
          }))}
          onChange={(intent) => patch({ intent })}
        />
      </PanelField>

      <div className="flex min-w-0 flex-col">
        <SectionLink
          title={ui.automation.panel.sectionWhoSees}
          summary={rolesSummary(action.rules, category)}
          onClick={() => onOpenSection('roles')}
        />
        <SectionLink
          title={ui.automation.settings.showConditions}
          summary={showConditionsSummary(action.rules)}
          onClick={() => onOpenSection('conditions')}
        />
        <SectionLink
          title={ui.automation.settings.checks}
          summary={checksSummary(action.rules, category)}
          onClick={() => onOpenSection('checks')}
        />
        <SectionLink
          title={ui.automation.steps.section}
          summary={stepsSummary(action.rules)}
          onClick={() => onOpenSection('steps')}
        />
        {needsWindowOrSteps ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {ui.automation.panel.actionNeedsFormOrSteps}
          </p>
        ) : null}
        <SectionLink
          title={ui.automation.panel.actionWindow}
          summary={
            action.form?.enabled && action.form.title?.trim()
              ? action.form.title
              : windowSummary(action.form)
          }
          onClick={() => onOpenSection('window')}
        />
        {windowWithoutSections ? (
          <p role="alert" className="mt-1 text-xs text-danger">
            {ui.automation.problems.action_window_empty}
          </p>
        ) : null}
      </div>

      {!readOnly ? (
        <PanelDanger onClick={() => store().removeAction(action.id)}>
          {ui.automation.panel.deleteAction}
        </PanelDanger>
      ) : null}
    </>
  );
}
