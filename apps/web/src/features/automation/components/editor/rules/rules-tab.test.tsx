// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowDraftDocument, WorkflowRule, WorkflowRuleState } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: [{ id: 'f1', name: 'Срок', type: 'date', bindings: null }],
  }),
}));
vi.mock('../../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: [] }),
}));
vi.mock('../../../../../shared/ui/people-field.js', () => ({
  PeopleField: ({ ariaLabel }: { ariaLabel: string }) => <div aria-label={ariaLabel} />,
}));
vi.mock('../panel/use-step-lookups.js', () => ({
  // Справочники фраз шага тесту не нужны: правила без шагов.
  useStepLookups: () => ({
    types: [],
    fieldName: () => null,
    typeName: () => null,
    buttonName: () => null,
    stageName: () => null,
    userName: () => null,
    templateName: () => null,
  }),
}));

import { ruleHandlers } from '../../../api/mocks/rule-handlers.js';
import { useRouteDocStore } from '../../../model/route-doc-store.js';
import { RulesTab } from './rules-tab.js';

const r = ui.automation.rulesUi;
const WF = '00000000-0000-4000-8000-0000000000f1';
const TYPE = '00000000-0000-4000-8000-0000000000c1';
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const R1 = '00000000-0000-4000-8000-0000000000a1';
const R2 = '00000000-0000-4000-8000-0000000000a2';

const rule = (id: string, name: string, patch: Partial<WorkflowRule> = {}): WorkflowRule => ({
  id,
  name,
  enabled: true,
  ownerId: null,
  event: { kind: 'record_created' },
  conditions: [],
  steps: [],
  onAutomation: false,
  ...patch,
});

const doc = (rules: WorkflowRule[]): WorkflowDraftDocument =>
  ({
    stages: [
      { id: S1, name: 'В работе' },
      { id: S2, name: 'Готово' },
    ],
    transitions: [],
    rules,
  }) as unknown as WorkflowDraftDocument;

/** Состояния правил: базовый мок отдаёт пусто, тест подставляет свои. */
let states: WorkflowRuleState[] = [];

const server = setupServer(...ruleHandlers);

/** Карточка держит выбор правила: вкладка только сообщает клик. */
function Harness({ readOnly = false }: { readOnly?: boolean }) {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <RulesTab
      workflowId={WF}
      category="task"
      typeId={TYPE}
      readOnly={readOnly}
      selectedRuleId={selected}
      onSelectRule={setSelected}
    />
  );
}

function renderTab(patch: { readOnly?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<Harness readOnly={patch.readOnly} />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

/** Карточки списка правил: каждая — `role="listitem"`. */
const ruleRows = () => screen.queryAllByRole('listitem');

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
beforeEach(() => {
  localStorage.clear();
  states = [];
  server.use(
    http.get('/api/v1/workflows/:workflowId/rules/states', () => HttpResponse.json(states)),
    http.get('/api/v1/registries', () => HttpResponse.json([])),
  );
  useRouteDocStore.setState({
    document: doc([rule(R1, 'Напомнить о сроке')]),
    baseline: doc([rule(R1, 'Напомнить о сроке')]),
    past: [],
    future: [],
    dirty: false,
    lastEdit: null,
    draftSavedAt: null,
  });
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
});
afterAll(() => server.close());

describe('вкладка «Правила» типа процесса (#448)', () => {
  it('правил нет — пустое состояние и «Добавить правило»', () => {
    useRouteDocStore.setState({ document: doc([]), baseline: doc([]) });
    renderTab();

    expect(screen.getByText(r.empty)).toBeTruthy();
    expect(screen.getByRole('button', { name: r.add })).toBeTruthy();
  });

  it('«Добавить правило» создаёт правило в документе и открывает его в центральном окне', () => {
    renderTab();
    expect(ruleRows()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: r.add }));

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(useRouteDocStore.getState().document.rules).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(ruleRows()).toHaveLength(2);
  });

  it('смена события на «Статус достигнут» показывает выбор статуса документа', () => {
    renderTab();
    fireEvent.click(screen.getByText('Напомнить о сроке'));

    fireEvent.click(screen.getByRole('combobox', { name: r.rowEvent }));
    fireEvent.click(screen.getByRole('option', { name: r.events.stage_reached }));

    expect(screen.getByRole('combobox', { name: r.events.stage_reached }).textContent).toContain(
      'В работе',
    );
    expect(useRouteDocStore.getState().document.rules?.[0]?.event).toEqual({
      kind: 'stage_reached',
      stageId: S1,
    });
  });

  it('журнал показывает запуски из MSW: сработало по записи и не сработало по условию', async () => {
    renderTab();
    fireEvent.click(screen.getByText('Напомнить о сроке'));
    fireEvent.click(screen.getByRole('tab', { name: r.sectionJournal }));

    expect(
      await screen.findByText(new RegExp(`${r.runStatus.done} · Согласовать узел В-12`)),
    ).toBeTruthy();
    expect(
      screen.getByText(
        new RegExp(`${r.runStatus.skipped} · Согласовать узел В-12 · ${r.runReasons.condition}1`),
      ),
    ).toBeTruthy();
    // Что сделал шаг — в той же строке журнала.
    expect(screen.getByText(/Проверить смету/)).toBeTruthy();
  });

  it('автоотключённое правило: бейдж на карточке и «Включить снова» в окне вызывает enable', async () => {
    states = [{ ruleId: R1, failures: 5, disabledAt: '2026-11-24T10:00:00.000Z' }];
    const enable = vi.fn();
    server.use(
      http.post('/api/v1/workflows/:workflowId/rules/:ruleId/enable', ({ params }) => {
        enable(String(params.ruleId));
        return HttpResponse.json({ ruleId: String(params.ruleId), failures: 0, disabledAt: null });
      }),
    );
    renderTab();

    expect(await screen.findByLabelText(r.disabledByFailures)).toBeTruthy();
    fireEvent.click(screen.getByText('Напомнить о сроке'));
    expect(screen.getByText(r.enableAgainHint)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: r.enableAgain }));
    await waitFor(() => expect(enable).toHaveBeenCalledWith(R1));
  });

  it('только просмотр: список виден, добавления и удаления нет, фоновый запрос states не уходит (W3-10-2, #1920)', async () => {
    const statesSpy = vi.fn();
    server.use(
      http.get('/api/v1/workflows/:workflowId/rules/states', () => {
        statesSpy();
        return HttpResponse.json([], { status: 403 });
      }),
    );
    useRouteDocStore.setState({ document: doc([rule(R1, 'Напомнить'), rule(R2, 'Смета')]) });
    renderTab({ readOnly: true });

    expect(screen.queryByRole('button', { name: r.add })).toBeNull();
    expect(screen.queryByRole('button', { name: r.remove })).toBeNull();
    expect(ruleRows()).toHaveLength(2);
    // Открываем правило в readOnly — вкладка «Журнал» скрыта (не шлёт фоновый 403 /runs).
    fireEvent.click(screen.getByText('Напомнить'));
    expect(screen.queryByRole('tab', { name: r.sectionJournal })).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(statesSpy).not.toHaveBeenCalled();
  });

  it('выключенное правило показывает бейдж «Выключено», адаптивный контейнер и тумблер (#1966)', () => {
    useRouteDocStore.setState({
      document: doc([rule(R1, 'QA10-T6 Уведомление в чат при создании', { enabled: false })]),
    });
    const { container } = renderTab();

    expect(screen.getByText('QA10-T6 Уведомление в чат при создании')).toBeTruthy();
    expect(screen.getByText(r.disabledBadge)).toBeTruthy();
    const toggle = screen.getByRole('switch', {
      name: `QA10-T6 Уведомление в чат при создании: ${r.enabled}`,
    });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    // Контейнер списка использует container query для перестройки карточки на узких экранах (1024px).
    expect(container.querySelector('[class*="@container/entity-list"]')).toBeTruthy();
  });
});
