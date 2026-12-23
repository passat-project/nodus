import { describe, expect, it, vi } from 'vitest';
import {
  Permission,
  type CreationForm,
  type ProcessType,
  type TaskTemplate,
} from '@nodus/contracts';

import { buildCreateTaskFormDescriptor } from './step-inputs.helpers.js';

/** Тест маскировки скрытых пресетов в `buildCreateTaskFormDescriptor` (#1808 security). */

const TYPE_ID = '10000000-0000-4000-8000-000000000001';
const SECRET_PROJECT_ID = '20000000-0000-4000-8000-000000000099';
const CF_ID = '30000000-0000-4000-8000-000000000005';

const CUSTOM_BRANCH_FORM: CreationForm = {
  fields: [
    { key: 'project', label: null, required: false, preset: SECRET_PROJECT_ID },
    { key: `cf.${CF_ID}`, label: null, required: false, preset: 'секретный-код' },
    { key: 'description', label: null, required: false, preset: null },
  ],
  chips: [],
};

const TYPE = {
  id: TYPE_ID,
  category: 'task',
  archivedAt: null,
  creationForm: CUSTOM_BRANCH_FORM,
} as unknown as ProcessType;

const TEMPLATE = {
  id: 'tpl-1',
  typeId: TYPE_ID,
  name: 'Шаблон',
  titleFormula: null,
  descriptionFormula: null,
  assigneeSource: null,
  deadlineOffsetDays: null,
  fields: {},
} as unknown as TaskTemplate;

function makeParams(permissions: string[]) {
  return {
    tx: {} as never,
    catalog: { typeById: vi.fn(async () => TYPE) } as never,
    runner: {
      text: vi.fn(async () => 'Подзадача'),
      values: vi.fn(async () => ({})),
    } as never,
    resolveCreation: {
      resolveFormForContext: vi.fn(async () => CUSTOM_BRANCH_FORM),
    } as never,
    entity: { kind: 'task' as const, id: 'task-1' },
    actor: { id: 'u-1', permissions },
    template: TEMPLATE,
    defaults: new Map(),
    step: {
      id: 'step-1',
      kind: 'create_tasks' as const,
      condition: null,
      templateId: 'tpl-1',
      mode: { kind: 'single' as const },
      place: { kind: 'same_folder' as const },
      form: true,
      untilClosed: false,
    },
    source: {
      id: 'task-1',
      kind: 'task' as const,
      projectId: null,
      nodeId: null,
      values: {},
    } as never,
  };
}

describe('buildCreateTaskFormDescriptor: маскировка скрытых пресетов (#1808 security)', () => {
  it('маскирует значения пресетов для сотрудника без workflow.manage, сохраняя факт preset !== null', async () => {
    const desc = await buildCreateTaskFormDescriptor(makeParams([Permission.TASK_CREATE]));
    expect(desc?.creation.fields).toEqual([
      { key: 'project', label: null, required: false, preset: '' },
      { key: `cf.${CF_ID}`, label: null, required: false, preset: '' },
      { key: 'description', label: null, required: false, preset: null },
    ]);
  });

  it('отдаёт реальные значения пресетов администратору с workflow.manage', async () => {
    const desc = await buildCreateTaskFormDescriptor(makeParams([Permission.WORKFLOW_MANAGE]));
    expect(desc?.creation.fields[0]).toMatchObject({ key: 'project', preset: SECRET_PROJECT_ID });
    expect(desc?.creation.fields[1]).toMatchObject({ key: `cf.${CF_ID}`, preset: 'секретный-код' });
  });
});
