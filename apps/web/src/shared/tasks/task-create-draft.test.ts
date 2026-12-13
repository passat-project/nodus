import { describe, expect, it } from 'vitest';
import type { CreationForm } from '@nodus/contracts';

import {
  applyFormulaPrefill,
  emptyDraft,
  withValue,
  type FormulaPrefillTrace,
  type TaskCreateDraft,
} from './task-create-draft.js';

/** Черновик окна создания: формула подставляет описание и ответственного. */
const draft = (values: Record<string, unknown> = {}): TaskCreateDraft => ({
  ...emptyDraft(),
  values,
});

const trace = (
  auto: Record<string, unknown> = {},
  touched: readonly string[] = [],
): FormulaPrefillTrace => ({ auto, touched: new Set(touched) });

/** Правка человека: значение в черновике + метка «тронут» (как в окне). */
function edit(
  current: TaskCreateDraft,
  state: FormulaPrefillTrace,
  key: string,
  value: unknown,
): { draft: TaskCreateDraft; trace: FormulaPrefillTrace } {
  const touched = new Set(state.touched).add(key);
  const auto = { ...state.auto };
  delete auto[key];
  return { draft: withValue(current, key as never, value), trace: { auto, touched } };
}

describe('applyFormulaPrefill — подстановка формулы в окне создания (#632, Р12)', () => {
  it('нетронутые слоты получают значение, метки авто сохраняются', () => {
    const result = applyFormulaPrefill(draft(), { description: 'Из формулы' }, trace());
    expect(result.draft.values).toEqual({ description: 'Из формулы' });
    expect(result.auto).toEqual({ description: 'Из формулы' });
  });

  it('смена места обновляет авто-слот и не затирает ручной ввод', () => {
    const first = applyFormulaPrefill(draft(), { description: 'Старое', assignee: 'u1' }, trace());
    const manual = edit(first.draft, { auto: first.auto, touched: new Set() }, 'assignee', 'u2');
    const second = applyFormulaPrefill(
      manual.draft,
      { description: 'Новое', assignee: 'u3' },
      manual.trace,
    );
    expect(second.draft.values).toEqual({ description: 'Новое', assignee: 'u2' });
    expect(second.auto).toEqual({ description: 'Новое' });
  });

  it('очистка слота человеком — тоже правка: ре-эвал слот не заполняет (A8-3)', () => {
    const filled = applyFormulaPrefill(draft(), { description: 'Из формулы' }, trace());
    // Человек стёр поле (withValue удаляет ключ — значения в черновике нет).
    const cleared = edit(
      filled.draft,
      { auto: filled.auto, touched: new Set() },
      'description',
      null,
    );
    expect(cleared.draft.values.description).toBeUndefined();
    const reeval = applyFormulaPrefill(
      cleared.draft,
      { description: 'Новое место' },
      cleared.trace,
    );
    expect(reeval.draft.values.description).toBeUndefined();
    expect(reeval.auto).toEqual({});
  });

  it('слот пропал из формулы: авто-значение снимается, ручное остаётся', () => {
    const filled = applyFormulaPrefill(
      draft(),
      { description: 'Формула', assignee: 'u1' },
      trace(),
    );
    const manual = edit(filled.draft, { auto: filled.auto, touched: new Set() }, 'assignee', 'u2');
    const gone = applyFormulaPrefill(manual.draft, {}, manual.trace);
    expect(gone.draft.values).toEqual({ assignee: 'u2' });
    expect(gone.auto).toEqual({});
  });

  it('протухшая метка удаляется: значение в слоте уже не формульное (A8-4)', () => {
    const filled = applyFormulaPrefill(draft(), { description: 'Формула' }, trace());
    // Метка есть, а значение в черновике изменено мимо обработчика (защита).
    const changed = { ...filled.draft, values: { description: 'Ручное' } };
    const reeval = applyFormulaPrefill(
      changed,
      { description: 'Новое' },
      {
        auto: filled.auto,
        touched: new Set(),
      },
    );
    expect(reeval.draft.values.description).toBe('Ручное');
    expect(reeval.auto).toEqual({});
  });

  it('переоткрытие окна: прежние авто-метки не влияют (A8-4)', () => {
    const filled = applyFormulaPrefill(draft(), { description: 'Формула' }, trace());
    // Окно переоткрыли: черновик чистый, след префилла сброшен.
    const reopened = applyFormulaPrefill(draft(), { description: 'Формула' }, trace());
    expect(reopened.draft.values).toEqual(filled.draft.values);
    expect(reopened.auto).toEqual({ description: 'Формула' });
  });
});

describe('buildCreateBody — ссылка-связка из сообщения (#863)', () => {
  it('в поле описания ссылки нет, в сохранённое тело она добавляется', async () => {
    const { buildCreateBody } = await import('./task-create-draft.js');
    const form: CreationForm = {
      fields: [{ key: 'description', label: null, required: false, preset: null }],
      chips: [],
    };
    const body = buildCreateBody(
      {
        ...emptyDraft(),
        title: 'Задача',
        values: { description: 'Задача создана на основе сообщения:' },
      },
      {
        sourceMessageId: '60000000-0000-4000-8000-000000000001',
        source: { kind: 'message', url: 'http://localhost:5173/chat/a?message=b' },
      },
      form,
    );

    expect(body.description).toBe(
      'Задача создана на основе сообщения:\n\nСообщение в чате: http://localhost:5173/chat/a?message=b',
    );
  });

  it('при скрытом пресете project не пробрасывает чужой projectId и nodeId (#1390)', async () => {
    const { buildCreateBody } = await import('./task-create-draft.js');
    const PROJECT_A = '11111111-1111-4111-8111-111111111111';
    const PROJECT_B = '22222222-2222-4222-8222-222222222222';
    const NODE_A = '33333333-3333-4333-8333-333333333333';
    const maskedForm: CreationForm = {
      fields: [{ key: 'project', label: null, required: false, preset: '' }],
      chips: [],
    };
    const body = buildCreateBody(
      { ...emptyDraft({ projectId: PROJECT_A, nodeId: NODE_A }), title: 'Переработка' },
      { projectId: PROJECT_A, nodeId: NODE_A },
      maskedForm,
    );
    expect(body.projectId).toBeUndefined();
    expect(body.nodeId).toBeUndefined();

    // Если известный админу пресет совпадает с проектом входа — nodeId сохраняется.
    const sameProjectForm: CreationForm = {
      fields: [{ key: 'project', label: null, required: false, preset: PROJECT_B }],
      chips: [],
    };
    const sameBody = buildCreateBody(
      { ...emptyDraft({ projectId: PROJECT_B, nodeId: NODE_A }), title: 'Переработка' },
      { projectId: PROJECT_B, nodeId: NODE_A },
      sameProjectForm,
    );
    expect(sameBody.projectId).toBeUndefined();
    expect(sameBody.nodeId).toBe(NODE_A);

    // Глобальный вход (prefill.projectId пуст), пользователь выбрал PROJECT_B и NODE_A,
    // затем переключился на тип с известным пресетом PROJECT_B → nodeId сохраняется.
    const fromDraftProject = buildCreateBody(
      {
        ...emptyDraft(),
        title: 'Переработка',
        values: { project: PROJECT_B },
        nodeId: NODE_A,
      },
      {},
      sameProjectForm,
    );
    expect(fromDraftProject.projectId).toBeUndefined();
    expect(fromDraftProject.nodeId).toBe(NODE_A);

    // Вход из PROJECT_B, пользователь переключил черновик на PROJECT_A и выбрал NODE_A,
    // затем выбрал тип с пресетом PROJECT_B → чужой nodeId отбрасывается.
    const switchedAway = buildCreateBody(
      {
        ...emptyDraft({ projectId: PROJECT_B }),
        title: 'Переработка',
        values: { project: PROJECT_A },
        nodeId: NODE_A,
      },
      { projectId: PROJECT_B },
      sameProjectForm,
    );
    expect(switchedAway.projectId).toBeUndefined();
    expect(switchedAway.nodeId).toBeUndefined();
  });
});
