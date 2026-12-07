import type { ProcessCategory, WorkflowDraftTransition } from '@nodus/contracts';
import { WORKFLOW_VALIDATORS_BY_CATEGORY, ui } from '@nodus/contracts';
import type { LucideIcon } from 'lucide-react';
import {
  AppWindow,
  Eye,
  ListFilter,
  ShieldCheck,
  SlidersHorizontal,
  UserCheck,
  Users,
  Workflow,
} from 'lucide-react';

import { plural } from '../../../../../shared/lib/format.js';
import { deciderSourcesOf } from '../../../model/transition-rules.js';

/**
 * Разделы окна настроек элемента маршрута (#1076): правая панель — навигация
 * со сводками, настройка — окно по центру с этими разделами колонкой слева.
 * Состав — по элементу и категории (у письма каталог системный: только
 * просмотр видимости, особых правил и окна), порядок — как в панели.
 */
export type SettingsSection =
  'general' | 'roles' | 'deciders' | 'press' | 'conditions' | 'checks' | 'steps' | 'window';

export type SettingsOwner = 'transition' | 'action';

const TASK_TRANSITION: readonly SettingsSection[] = [
  'general',
  'roles',
  'deciders',
  'press',
  'conditions',
  'checks',
  'steps',
  'window',
];
const LETTER_TRANSITION: readonly SettingsSection[] = [
  'general',
  'roles',
  'press',
  'conditions',
  'checks',
  'steps',
  'window',
];
const TASK_ACTION: readonly SettingsSection[] = [
  'general',
  'roles',
  'deciders',
  'conditions',
  'checks',
  'steps',
  'window',
];
/** У письма решающих нет — действие письма раздел не показывает. */
const LETTER_ACTION: readonly SettingsSection[] = [
  'general',
  'roles',
  'conditions',
  'checks',
  'steps',
  'window',
];

/** У проекта решающих и коллективного нажатия нет — только основное, роли, условия, проверки, шаги и окно (#856). */
const PROJECT_TRANSITION: readonly SettingsSection[] = [
  'general',
  'roles',
  'conditions',
  'checks',
  'steps',
  'window',
];
const PROJECT_ACTION: readonly SettingsSection[] = [
  'general',
  'roles',
  'conditions',
  'checks',
  'steps',
  'window',
];

export function sectionsOf(owner: SettingsOwner, category: ProcessCategory) {
  if (owner === 'action') {
    if (category === 'task') return TASK_ACTION;
    return category === 'project' ? PROJECT_ACTION : LETTER_ACTION;
  }
  if (category === 'task') return TASK_TRANSITION;
  return category === 'project' ? PROJECT_TRANSITION : LETTER_TRANSITION;
}

export const SECTION_ICON: Record<SettingsSection, LucideIcon> = {
  general: SlidersHorizontal,
  roles: Eye,
  deciders: UserCheck,
  press: Users,
  conditions: ListFilter,
  checks: ShieldCheck,
  steps: Workflow,
  window: AppWindow,
};

export function sectionLabel(section: SettingsSection, owner: SettingsOwner): string {
  const p = ui.automation.panel;
  switch (section) {
    case 'general':
      return ui.automation.settings.general;
    case 'roles':
      return p.sectionWhoSees;
    case 'deciders':
      return ui.automation.deciders.sectionTitle;
    case 'press':
      return ui.automation.press.sectionTitle;
    case 'conditions':
      return ui.automation.settings.showConditions;
    case 'checks':
      return ui.automation.settings.checks;
    case 'steps':
      return ui.automation.steps.section;
    case 'window':
      return owner === 'action' ? p.actionWindow : p.sectionWindow;
  }
}

type Rules = WorkflowDraftTransition['rules'];

/** Условия показа: условия по записям и формулы (прячут кнопку). */
export function showConditionCount(rules: Rules): number {
  return rules.conditions.filter((c) => c.kind === 'records' || c.kind === 'formula').length;
}

/** Проверки: включённые готовые (по категории) и свои (выборка, формула). */
export function checkLabels(rules: Rules, category: ProcessCategory): string[] {
  const presets = WORKFLOW_VALIDATORS_BY_CATEGORY[category] as readonly string[];
  return rules.validators.flatMap((v) => {
    if (v.kind === 'records' || v.kind === 'formula') {
      return [v.title.trim() || ui.automation.validators[v.kind]];
    }
    return presets.includes(v.kind) ? [ui.automation.validators[v.kind]] : [];
  });
}

/** Число в строке навигации окна: сколько в разделе настроено. */
export function sectionBadge(
  section: SettingsSection,
  rules: Rules,
  category: ProcessCategory,
): number | undefined {
  const count =
    section === 'conditions'
      ? showConditionCount(rules)
      : section === 'checks'
        ? checkLabels(rules, category).length
        : section === 'deciders'
          ? deciderSourcesOf(rules).length
          : section === 'steps'
            ? rules.steps.length
            : 0;
  return count > 0 ? count : undefined;
}

/** Сводка строки «Шаги» правой панели (#634): сколько шагов у кнопки. */
export function stepsSummary(rules: Rules): string {
  const count = rules.steps.length;
  return count === 0
    ? ui.automation.steps.summaryEmpty
    : `${count} ${plural(count, ui.automation.steps.summary)}`;
}
