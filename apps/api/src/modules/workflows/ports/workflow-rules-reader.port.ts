import type { InjectionToken } from '@nestjs/common';
import type { DeciderSource, ProcessCategory } from '@nodus/contracts';

/**
 * Read-порт правил маршрутов для источников решающих (#433, ADR-0012):
 * модуль tasks не импортирует workflows, а спрашивает «какие живые переходы
 * кого-то ждут». Возвращается только то, что нужно движку и видимости;
 * документы и стадии — не здесь (`PROCESS_CATALOG_READER`).
 */

/** Живая кнопка с условиями `decider_in`: переход (#433) или действие без
 *  смены статуса (#633/#634). `fromStageId: null` — «из любого». */
export interface WorkflowDeciderTransition {
  workflowId: string;
  /** Вид кнопки: у действия нет смены статуса, поэтому цели нет. */
  kind: 'transition' | 'action';
  /** id кнопки — перехода или действия: единый ключ вакансии и видимости. */
  transitionId: string;
  fromStageId: string | null;
  /** Цель перехода и её состояние: правило «из любого» не действует
   *  между двумя «Итогами», self-loop держателя не создаёт. У действия
   *  цели нет — null. */
  toStageId: string | null;
  toStageSystemState: string | null;
  /** Кнопку жмёт человек (`action`) или служебная (`service`) — решающих
   *  интересуют только action-кнопки. */
  intent: 'action' | 'service';
  sources: readonly DeciderSource[];
}

export interface WorkflowRulesReader {
  /** Все живые кнопки категории (переходы и действия), у которых есть хотя
   *  бы один источник решающих. Битые правила пропускаются (warn), а не
   *  роняют чтение задач. */
  deciderTransitions(category: ProcessCategory): Promise<WorkflowDeciderTransition[]>;
}

export const WORKFLOW_RULES_READER: InjectionToken = 'WORKFLOW_RULES_READER';
