import { http, HttpResponse } from 'msw';
import type { WorkflowRuleRun, WorkflowRuleState } from '@nodus/contracts';

/** Моки журнала правил процесса (#448): состояния (сбои, автоотключение),
 *  последние запуски и «Включить снова». Сами правила живут в документе
 *  маршрута, поэтому мок отдаёт запуски по `ruleId` из адреса — журнал есть
 *  у любого правила демо. Состояния пусты: в демо ни одно правило ещё не
 *  отключалось после сбоев. */

const RUN_DONE = '4a000000-0000-4000-8000-000000000001';
const RUN_SKIPPED = '4a000000-0000-4000-8000-000000000002';
const RECORD = '5a000000-0000-4000-8000-000000000001';
const MADE = '5a000000-0000-4000-8000-000000000002';
const EVENT = '6a000000-0000-4000-8000-000000000001';

/** Два запуска: сработало по одной записи и не сработало по первому условию. */
function runsOf(ruleId: string): WorkflowRuleRun[] {
  return [
    {
      id: RUN_DONE,
      ruleId,
      recordKind: 'task',
      recordId: RECORD,
      recordName: 'Согласовать узел В-12',
      eventId: EVENT,
      status: 'done',
      reason: null,
      report: [
        {
          step: '1',
          kind: 'transition',
          skipped: false,
          records: [{ kind: 'task', id: MADE, name: 'Проверить смету' }],
        },
      ],
      createdAt: '2026-11-24T09:15:00.000Z',
    },
    {
      id: RUN_SKIPPED,
      ruleId,
      recordKind: 'task',
      recordId: RECORD,
      recordName: 'Согласовать узел В-12',
      eventId: EVENT,
      status: 'skipped',
      reason: { kind: 'condition', index: 0 },
      report: [],
      createdAt: '2026-11-23T16:40:00.000Z',
    },
  ];
}

export const ruleHandlers = [
  http.get('/api/v1/workflows/:workflowId/rules/states', () => HttpResponse.json([])),

  http.get('/api/v1/workflows/:workflowId/rules/:ruleId/runs', ({ params }) =>
    HttpResponse.json(runsOf(String(params.ruleId))),
  ),

  // Сброс счётчика сбоев: правило снова работает.
  http.post('/api/v1/workflows/:workflowId/rules/:ruleId/enable', ({ params }) =>
    HttpResponse.json({
      ruleId: String(params.ruleId),
      failures: 0,
      disabledAt: null,
    } satisfies WorkflowRuleState),
  ),
];
