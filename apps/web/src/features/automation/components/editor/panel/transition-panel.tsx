import type {
  ProcessCategory,
  TransitionDisplay,
  WorkflowDraftDocument,
  WorkflowDraftTransition,
} from '@nodus/contracts';
import { WORKFLOW_ROLES_BY_CATEGORY, ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { ArrowLeft, ArrowRight } from 'lucide-react';

import { useRouteDocStore } from '../../../model/route-doc-store.js';
import { deciderSourcesOf, rolesOf } from '../../../model/transition-rules.js';
import { pluralRu } from '../../../lib/plural-ru.js';
import {
  checkLabels,
  showConditionCount,
  stepsSummary,
  type SettingsSection,
} from './element-settings-sections.js';
import {
  PanelDanger,
  PanelField,
  SectionLink,
  Segmented,
  focusName,
} from '../../../../../shared/ui/panel/panel-kit.js';
import { pressSummary } from './transition-press-section.js';

const ANY = 'any';
const DISPLAYS: readonly Exclude<TransitionDisplay, 'menu'>[] = ['primary', 'button'];

/** Сводка «Кто видит»: роли категории, решающие (#433) или «Никто». */
export function rolesSummary(rules: WorkflowDraftTransition['rules'], category: ProcessCategory) {
  const roles = rolesOf(rules);
  const deciderSources = deciderSourcesOf(rules);
  const roleOrder = WORKFLOW_ROLES_BY_CATEGORY[category];
  if (roles.size > 0) {
    return roleOrder
      .filter((r) => roles.has(r))
      .map((r) => ui.automation.roles[r])
      .join(', ');
  }
  return deciderSources.length > 0
    ? ui.automation.deciders.rolesOnlyDeciders
    : ui.automation.panel.nobody;
}

/** Сводка «Условия показа» (#635, #1076): сколько условий прячут кнопку. */
export function showConditionsSummary(rules: WorkflowDraftTransition['rules']): string {
  const count = showConditionCount(rules);
  return count > 0
    ? `${count} ${pluralRu(count, ui.automation.settings.summaryConditions)}`
    : ui.automation.panel.noConditions;
}

/** Сводка «Проверки»: названия, как их увидит сотрудник в причине отказа. */
export function checksSummary(
  rules: WorkflowDraftTransition['rules'],
  category: ProcessCategory,
): string {
  const labels = checkLabels(rules, category);
  return labels.length > 0 ? labels.join(', ') : ui.automation.panel.noConditions;
}

/** Сводка «Окно»: выключено, пустое или состав разделов. */
export function windowSummary(form: WorkflowDraftTransition['form']): string {
  if (!form.enabled) return ui.automation.window.summaryOff;
  if (form.sections.length === 0) return ui.automation.window.summaryEmpty;
  return form.sections
    .map((section) =>
      'label' in section && section.label?.trim()
        ? section.label
        : ui.automation.window.sections[section.kind],
    )
    .join(', ');
}

/** Сводки разделов (строка под названием раздела). */
export function sectionSummaries(
  transition: WorkflowDraftTransition,
  doc: WorkflowDraftDocument,
  category: ProcessCategory = 'task',
) {
  const deciderSources = deciderSourcesOf(transition.rules);
  return {
    roles: rolesSummary(transition.rules, category),
    press: pressSummary(transition),
    deciders:
      deciderSources.length === 0
        ? ui.automation.deciders.summaryEmpty
        : deciderSources
            .map((source) => {
              switch (source.kind) {
                case 'manager_of':
                  return source.of === 'creator'
                    ? ui.automation.deciders.managerOf.creator
                    : ui.automation.deciders.managerOf.assignee;
                case 'employees':
                  return `${ui.automation.deciders.sources.employees} (${source.userIds.length})`;
                case 'field':
                  return ui.automation.deciders.sources.field;
                case 'project_role':
                  return `${ui.automation.deciders.sources.project_role}: ${ui.automation.deciders.projectRole[source.role]}`;
              }
            })
            .join(', '),
    conditions: showConditionsSummary(transition.rules),
    checks: checksSummary(transition.rules, category),
    steps: stepsSummary(transition.rules),
    window: windowSummary(transition.form),
  };
}

/**
 * Панель кнопки-перехода (#378 ред. 2; #1076 — панель = навигация): сверху
 * ссылка возврата к исходному статусу, «Откуда → Куда», название и два режима
 * показа (`Главная` / `Обычная`); редкие параметры (редкая кнопка под чертой,
 * смысл кнопки для задач) вынесены в центральное окно настроек («Основное»).
 * Далее — строки разделов со сводками, открывающие центральное окно на нужном
 * разделе; внизу удаление.
 */
export function TransitionPanel({
  transition: t,
  document: doc,
  readOnly,
  autoFocusName,
  onOpenSection,
  category = 'task',
}: {
  transition: WorkflowDraftTransition;
  document: WorkflowDraftDocument;
  readOnly: boolean;
  autoFocusName: boolean;
  /** Строка раздела открывает окно настроек кнопки на этом разделе (#1076). */
  onOpenSection: (section: SettingsSection) => void;
  /** Категория типа (Р6): у письма свои роли, нет гейтов и route_if,
   *  а пост-действие «Присвоить номер» только показывается. */
  category?: ProcessCategory;
}) {
  const store = useRouteDocStore.getState;
  const patch = (value: Partial<WorkflowDraftTransition>) => store().patchTransition(t.id, value);
  const summaries = sectionSummaries(t, doc, category);
  const stageName = (id: string | null) =>
    id === null ? ui.automation.anyStatus : (doc.stages.find((s) => s.id === id)?.name ?? '');
  const displayValue: 'primary' | 'button' = t.display === 'primary' ? 'primary' : 'button';
  const generalExtras: string[] = [];
  if (t.display === 'menu') generalExtras.push(ui.automation.panel.displaySegments.menu);
  if (category === 'task' && t.intent === 'service') {
    generalExtras.push(ui.automation.panel.intentSegments.service);
  }

  return (
    <>
      {t.fromStageId ? (
        <button
          type="button"
          onClick={() => store().select({ kind: 'stage', id: t.fromStageId! })}
          className="-mt-1 inline-flex w-fit max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <ArrowLeft className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          <span className="truncate">
            {`${ui.automation.panel.backToStage} «${stageName(t.fromStageId)}»`}
          </span>
        </button>
      ) : null}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
        <PanelField label={ui.automation.fromStage}>
          <Select
            value={t.fromStageId ?? ANY}
            disabled={readOnly}
            onValueChange={(value) => patch({ fromStageId: value === ANY ? null : value })}
          >
            <SelectTrigger
              className="w-full min-w-0 [&_[data-slot=select-value]]:block [&_[data-slot=select-value]]:truncate"
              aria-label={ui.automation.fromStage}
              title={stageName(t.fromStageId)}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              <SelectItem value={ANY}>{ui.automation.anyStatus}</SelectItem>
              {doc.stages
                .filter((s) => s.id !== t.toStageId)
                .map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </PanelField>
        <ArrowRight className="mb-2 size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
        <PanelField label={ui.automation.toStage}>
          <Select
            value={t.toStageId}
            disabled={readOnly}
            onValueChange={(value) => patch({ toStageId: value })}
          >
            <SelectTrigger
              className="w-full min-w-0 [&_[data-slot=select-value]]:block [&_[data-slot=select-value]]:truncate"
              aria-label={ui.automation.toStage}
              title={stageName(t.toStageId)}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              {doc.stages
                .filter((s) => s.id !== t.fromStageId)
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
          key={t.id}
          value={t.name}
          maxLength={32}
          readOnly={readOnly}
          ref={autoFocusName ? focusName : undefined}
          onChange={(event) => patch({ name: event.target.value })}
        />
      </PanelField>

      <PanelField
        label={ui.automation.panel.display}
        hint={ui.automation.panel.displayHints[t.display]}
      >
        <Segmented
          value={displayValue}
          disabled={readOnly}
          options={DISPLAYS.map((d) => ({
            value: d,
            label: ui.automation.panel.displaySegments[d],
          }))}
          onChange={(display) =>
            display === 'primary' ? store().setTransitionPrimary(t.id) : patch({ display })
          }
        />
      </PanelField>

      <div className="flex min-w-0 flex-col">
        <SectionLink
          title={ui.automation.panel.advancedSection}
          summary={
            generalExtras.length > 0
              ? generalExtras.join(' · ')
              : ui.automation.panel.advancedDefaultSummary
          }
          onClick={() => onOpenSection('general')}
        />
        <SectionLink
          title={ui.automation.panel.sectionWhoSees}
          summary={summaries.roles}
          onClick={() => onOpenSection('roles')}
        />
        {category === 'task' ? (
          <SectionLink
            title={ui.automation.deciders.sectionTitle}
            summary={summaries.deciders}
            onClick={() => onOpenSection('deciders')}
          />
        ) : null}
        {category === 'task' ? (
          <SectionLink
            title={ui.automation.press.sectionTitle}
            summary={summaries.press}
            onClick={() => onOpenSection('press')}
          />
        ) : null}
        <SectionLink
          title={ui.automation.settings.showConditions}
          summary={summaries.conditions}
          onClick={() => onOpenSection('conditions')}
        />
        <SectionLink
          title={ui.automation.settings.checks}
          summary={summaries.checks}
          onClick={() => onOpenSection('checks')}
        />
        <SectionLink
          title={ui.automation.steps.section}
          summary={summaries.steps}
          onClick={() => onOpenSection('steps')}
        />
        <SectionLink
          title={ui.automation.panel.sectionWindow}
          summary={summaries.window}
          onClick={() => onOpenSection('window')}
        />
      </div>

      {!readOnly ? (
        <PanelDanger onClick={() => store().removeTransition(t.id)}>
          {ui.automation.deleteTransition}
        </PanelDanger>
      ) : null}
    </>
  );
}
