// @vitest-environment jsdom
import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EffectiveSection, StepInputDescriptor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

vi.mock('./window-sections.js', () => ({
  WindowSection: ({ section }: { section: EffectiveSection }) => (
    <div data-testid={`sec-${section.kind}`} />
  ),
}));
vi.mock('./submission-block.js', () => ({
  SubmissionBlock: () => <div data-testid="submission-block" />,
}));

import { stepInputsBody, stepInputsComplete, useStepInputsState } from './step-inputs.helpers.js';
import { buildWindowSectionApi, TransitionWindowBody } from './transition-window-body.js';
import { useWindowDraft } from './use-window-draft.js';
import { missingLabel, PREVIEW_CONTEXT, sectionTitle, splitWindowPages } from './window-labels.js';

const f = ui.projectScheme.forms;

/** Создаёт дескриптор шага с дефолтными полями. */
function makeStep(overrides: Partial<StepInputDescriptor> = {}): StepInputDescriptor {
  return {
    stepId: 's1',
    templateName: 'Шаг 1',
    picks: null,
    assignee: null,
    defaultAssignee: null,
    folder: false,
    projectId: null,
    pickPeople: false,
    rows: false,
    rowDefaults: null,
    form: null,
    ...overrides,
  };
}

afterEach(cleanup);

describe('window-labels, transition-window-body и step-inputs.helpers (#38, #463, #496, #557)', () => {
  it('возвращает подписи всех разделов, missingLabel и разбивает на страницы splitWindowPages', () => {
    const s = (v: Record<string, unknown>) => v as unknown as EffectiveSection;
    expect(sectionTitle(s({ kind: 'delivery_mail' }))).toBe(ui.letters.outgoing.sendMailTitle);
    expect(sectionTitle(s({ kind: 'delivery_other' }))).toBe(ui.letters.outgoing.sendMethodLabel);
    expect(sectionTitle(s({ kind: 'confirm_actor' }))).toBe(ui.letters.outgoing.signMethodLabel);
    expect(sectionTitle(s({ kind: 'project_composition' }))).toBe(f.compositionElement);
    expect(sectionTitle(s({ kind: 'page_break', label: '' }))).toBe(f.pageBreak);

    expect(missingLabel('delivery_mail')).toBe(ui.letters.outgoing.sendMailTitle);
    expect(missingLabel('delivery_other')).toBe(ui.letters.outgoing.sendMethodLabel);
    expect(missingLabel('confirm_actor')).toBe(ui.letters.outgoing.signMethodLabel);

    const pages = splitWindowPages(
      [
        s({ kind: 'page_break', label: 'Шаг А' }),
        s({ kind: 'comment' }),
        s({ kind: 'page_break', label: '  ' }),
        s({ kind: 'time' }),
      ],
      'Первый',
    );
    expect(pages.map((p) => p.label)).toEqual(['Шаг А', 'Первый']);
    expect(pages[0]?.items).toHaveLength(1);
    expect(pages[1]?.items).toHaveLength(1);
  });

  it('buildWindowSectionApi и TransitionWindowBody обрабатывают null context, locks, hint и fields', () => {
    const { result } = renderHook(() => useWindowDraft(null));
    const tr = {
      name: 'Отправить',
      form: {
        enabled: true,
        windowWidth: 'normal' as const,
        title: '',
        sections: [],
        locks: [{ key: 'deadline' as const, editors: 'owners' as const }],
      },
    };
    expect(
      buildWindowSectionApi({
        context: null,
        draftState: result.current,
        sections: [],
        mode: 'live',
        transition: tr,
      }),
    ).toBeNull();

    const ctx = { ...PREVIEW_CONTEXT, entityId: 'task-1', currentStageName: 'В работе' };
    const api = buildWindowSectionApi({
      context: ctx,
      draftState: result.current,
      sections: [
        { kind: 'comment', origin: 'form', required: false, hint: 'Подсказка' } as EffectiveSection,
      ],
      mode: 'preview',
      renderSection: () => <span>custom</span>,
      transition: tr,
    })!;
    expect(api.disabled).toBe(true);
    expect(api.renderSection).toBeUndefined();
    expect(api.lockKeys).toEqual(['deadline']);

    render(
      <TransitionWindowBody
        safePageIndex={0}
        isLastPage
        variant="transition"
        mode="live"
        effectiveContext={{
          ...ctx,
          submission: {
            author: { id: 'u1', displayName: 'А', avatarUrl: null },
            result: { text: 'Ок', messageIds: [], attachmentIds: [] },
            createdAt: '2026-01-01T00:00:00Z',
          },
        }}
        stepDescriptors={[]}
        stepInputs={{}}
        setStepInputs={vi.fn()}
        pressReturnUserIds={[]}
        setPressReturnUserIds={vi.fn()}
        api={api}
        items={[
          { kind: 'fields', origin: 'form' } as EffectiveSection,
          {
            kind: 'comment',
            origin: 'form',
            required: false,
            hint: 'Пояснение',
          } as EffectiveSection,
        ]}
      />,
    );
    expect(screen.getByTestId('submission-block')).toBeTruthy();
    expect(screen.getByText('Пояснение')).toBeTruthy();
  });

  it('useStepInputsState сбрасывает ввод при смене transitionId и проверяет все ветки stepInputsComplete/Body', () => {
    const descPick = makeStep({
      stepId: 's1',
      picks: [{ value: 'v1', label: 'V1', assignee: null, issued: null, defaultChecked: true }],
      assignee: 'required',
    });
    const { result, rerender } = renderHook(({ id }) => useStepInputsState(id, [descPick]), {
      initialProps: { id: 'tr-1' },
    });
    expect(result.current[0]).toEqual({ s1: { picks: ['v1'] } });
    rerender({ id: 'tr-2' });
    expect(result.current[0]).toEqual({ s1: { picks: ['v1'] } });

    expect(stepInputsComplete([descPick], { s1: { picks: ['v1'] } })).toBe(false);
    expect(
      stepInputsComplete([makeStep({ stepId: 's1', rows: true })], {
        s1: { rows: [{ title: '' }] },
      }),
    ).toBe(false);
    expect(
      stepInputsComplete([makeStep({ stepId: 's1', rows: true })], {
        s1: { rows: [{ title: 'Сделать' }] },
      }),
    ).toBe(true);

    const regDesc = makeStep({
      stepId: 's-reg',
      registryForm: {
        registryId: 'r1',
        registryName: 'Реестр',
        form: { fields: [{ fieldId: 'f1', state: 'required' }] },
        defaults: {},
        lockedFieldIds: [],
      },
    });
    expect(stepInputsComplete([regDesc], {})).toBe(false);
    expect(stepInputsComplete([regDesc], { 's-reg': { registryFields: { f1: 'ok' } } })).toBe(true);

    const formDesc = makeStep({
      stepId: 's-form',
      form: {
        typeId: 'tt-1',
        creation: { fields: [], chips: [] },
        defaults: { title: 'База', customFields: { cf1: 'val', cf2: '' } },
      },
    });
    expect(stepInputsComplete([formDesc], {})).toBe(true);

    const body = stepInputsBody(
      [
        regDesc,
        makeStep({ stepId: 's-row', rows: true }),
        formDesc,
        makeStep({ stepId: 's-plain' }),
      ],
      {
        's-reg': { registryFields: { f1: 'ok', f2: '' } },
        's-row': { rows: [{ title: '  ' }, { title: 'Дело' }] },
        's-form': {
          task: { title: 'Имя', description: '  ', customFields: { cf1: 'v', empty: '' } },
        },
        's-plain': { picks: ['x'] },
      },
    );
    expect(body['s-reg']?.registryFields).toEqual({ f1: 'ok' });
    expect(body['s-row']?.rows).toEqual([{ title: 'Дело' }]);
    expect(body['s-form']?.task).toEqual({ title: 'Имя', customFields: { cf1: 'v' } });
    expect(body['s-plain']).toEqual({ picks: ['x'] });
  });
});
