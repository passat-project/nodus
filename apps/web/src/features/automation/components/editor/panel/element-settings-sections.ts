import type { ProcessCategory, WorkflowDraftTransition } from '@nodus/contracts';
import { WORKFLOW_VALIDATORS_BY_CATEGORY, ui } from '@nodus/contracts';
import type { LucideIcon } from 'lucide-react';
import { AppWindow, Eye, ListFilter, ShieldCheck, UserCheck, Users, Wand } from 'lucide-react';

import { deciderSourcesOf } from '../../../model/transition-rules.js';

/**
 * Разделы окна настроек элемента маршрута (#1076): правая панель — навигация
 * со сводками, настройка — окно по центру с этими разделами колонкой слева.
 * Состав — по элементу и категории (у письма каталог системный: только
 * просмотр видимости, особых правил и окна), порядок — как в панели.
 */
export type SettingsSection =
  'roles' | 'deciders' | 'press' | 'conditions' | 'checks' | 'rules' | 'window';

export type SettingsOwner = 'transition' | 'action';

const TASK_TRANSITION: readonly SettingsSection[] = [
  'roles',
  'deciders',
  'press',
  'conditions',
  'checks',
  'rules',
  'window',
];
const LETTER_TRANSITION: readonly SettingsSection[] = ['roles', 'rules', 'window'];
const ACTION: readonly SettingsSection[] = ['roles', 'conditions', 'checks', 'window'];

export function sectionsOf(owner: SettingsOwner, category: ProcessCategory) {
  if (owner === 'action') return ACTION;
  return category === 'task' ? TASK_TRANSITION : LETTER_TRANSITION;
}

export const SECTION_ICON: Record<SettingsSection, LucideIcon> = {
  roles: Eye,
  deciders: UserCheck,
  press: Users,
  conditions: ListFilter,
  checks: ShieldCheck,
  rules: Wand,
  window: AppWindow,
};

export function sectionLabel(section: SettingsSection, owner: SettingsOwner): string {
  const p = ui.automation.panel;
  switch (section) {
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
    case 'rules':
      return p.sectionRules;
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
          : 0;
  return count > 0 ? count : undefined;
}
