import {
  workflowRuleSchema,
  type WorkflowRule,
  type WorkflowTransitionRules,
} from '@nodus/contracts';
import { z } from 'zod';

import { DomainException } from '../../../core/errors/domain-exception.js';

/**
 * Утилиты ограниченного редактора экземплярного `Workflow` (#38 п.15):
 * канонический JSON, извлечение шагов `transition` с контекстом `for_each`,
 * цели `route_if` и проверка ограничений условий для редактора чужого проекта.
 */

/** Каноническая JSON-сериализация с рекурсивной сортировкой ключей объектов. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** Разбирает массив правил `workflow.rules` из JSONB, отбрасывая невалидные строки. */
export function parseStoredWorkflowRules(raw: unknown): WorkflowRule[] {
  const parsed = z.array(workflowRuleSchema).safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

/** Ключ сопоставления валидаторов без поля `override` (которое маскируется при чтении). */
export function validatorKey(v: WorkflowTransitionRules['validators'][number]): string {
  const copy = { ...(v as Record<string, unknown>) };
  delete copy.override;
  return canonicalJson(copy);
}

/** Рекурсивно собирает целевые стадии шагов `route_if` и коды `route_if_accept_required` (включая `for_each`). */
export function collectStepRouteTargets(
  steps: readonly unknown[] | undefined,
  stageIdByCode?: ReadonlyMap<string, string>,
): string[] {
  const targets: string[] = [];
  if (!Array.isArray(steps)) return targets;
  for (const raw of steps) {
    if (!raw || typeof raw !== 'object') continue;
    const step = raw as Record<string, unknown>;
    if (step.kind === 'route_if' && typeof step.toStageId === 'string') {
      targets.push(step.toStageId);
    } else if (step.kind === 'route_if_accept_required' && typeof step.stageCode === 'string') {
      const mapped = stageIdByCode?.get(step.stageCode);
      if (mapped) targets.push(mapped);
    }
    if (Array.isArray(step.steps)) {
      targets.push(...collectStepRouteTargets(step.steps, stageIdByCode));
    }
  }
  return targets;
}

/**
 * Рекурсивно извлекает все шаги `kind === 'transition'` с сохранением контекста обёрток (`for_each`:
 * `condition`, `target`), чтобы нельзя было вынести `transition` наружу или ослабить фильтр цикла.
 */
export function extractTransitionSteps(steps: readonly unknown[] | undefined): unknown[] {
  const out: unknown[] = [];
  if (!Array.isArray(steps)) return out;
  for (const raw of steps) {
    if (!raw || typeof raw !== 'object') continue;
    const step = raw as Record<string, unknown>;
    if (step.kind === 'transition') {
      out.push(step);
      continue;
    }
    if (Array.isArray(step.steps)) {
      const nested = extractTransitionSteps(step.steps);
      if (nested.length > 0) {
        out.push({
          kind: step.kind,
          condition: step.condition ?? null,
          target: step.target ?? null,
          steps: nested,
        });
      }
    }
  }
  return out;
}

/** Запрещает без `workflow.manage` добавлять или изменять шаги `kind === 'transition'`. */
export function assertNoNewOrModifiedTransitionSteps(
  liveSteps: readonly unknown[] | undefined,
  nextSteps: readonly unknown[] | undefined,
): void {
  if (
    canonicalJson(extractTransitionSteps(liveSteps)) !==
    canonicalJson(extractTransitionSteps(nextSteps))
  ) {
    throw DomainException.forbidden(
      'Cannot add or modify automatic transition steps without workflow.manage',
    );
  }
}

/**
 * Для редактора чужого проекта (`project.setup.manage`, не РП и не `project.manage`) запрещает
 * задавать `conditions`, расширяющие доступ за пределы руководства проекта (`manager`/`assistant`).
 */
export function assertManagementOnlyConditions(
  liveConditions: readonly unknown[] | undefined,
  nextConditions: readonly unknown[],
): void {
  if (liveConditions && canonicalJson(liveConditions) === canonicalJson(nextConditions)) return;
  const allowedRoles = new Set(['manager', 'assistant']);
  for (const raw of nextConditions) {
    const cond = raw as { kind?: string; roles?: readonly string[] };
    const isMgmtRole =
      cond.kind === 'role_in' &&
      Array.isArray(cond.roles) &&
      cond.roles.length > 0 &&
      cond.roles.every((r) => allowedRoles.has(r));
    if (!isMgmtRole) {
      throw DomainException.forbidden(
        'Cannot grant non-management access conditions on a project you do not manage',
      );
    }
  }
}
