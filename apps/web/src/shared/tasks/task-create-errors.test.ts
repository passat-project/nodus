import { describe, expect, it, vi } from 'vitest';
import { defaultCreationForm, ErrorCode, errorMessages, ui } from '@nodus/contracts';

import { ApiError } from '../api-client.js';
import { automationKeys } from '../api/automation-keys.js';
import { workflowKeys } from '../workflow/workflow-api.js';
import { emptyDraft } from './task-create-draft.js';
import { createFailureOf, secretMemberKeys } from './task-create-errors.js';
import { taskCreateSubmit } from './task-create-submit.js';

/** Отказы сервера в окне создания (#432, Р9): текст, подсветка, перечитка типов. */

const apiError = (code: string, details?: Record<string, unknown>) =>
  new ApiError(code, 'fail', code === ErrorCode.PROCESS_TYPE_FORBIDDEN ? 403 : 422, details);

describe('createFailureOf', () => {
  it('403 — тип недоступен: текст в окне и перечитать типы', () => {
    const failure = createFailureOf(apiError(ErrorCode.PROCESS_TYPE_FORBIDDEN));
    expect(failure).toMatchObject({ message: ui.taskCreate.forbidden, refetchTypes: true });
    expect(failure.invalidKeys.size).toBe(0);
  });

  it('422 «не хватает» — подсветка полей из details и перечитать типы', () => {
    const failure = createFailureOf(
      apiError(ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED, { fields: ['deadline', 'description'] }),
    );
    expect(failure.message).toBeNull();
    expect([...failure.invalidKeys]).toEqual(['deadline', 'description']);
    expect(failure.refetchTypes).toBe(true);
  });

  it('422 «дата в прошлом» — текст ошибки и подсветка полей из details (#437)', () => {
    const failure = createFailureOf(
      apiError(ErrorCode.PROCESS_TYPE_DATE_IN_PAST, { fields: ['cf.date-1', 'deadline'] }),
    );
    expect(failure.message).toBe(errorMessages[ErrorCode.PROCESS_TYPE_DATE_IN_PAST]);
    expect([...failure.invalidKeys]).toEqual(['cf.date-1', 'deadline']);
    expect(failure.refetchTypes).toBe(false);
  });

  it('422 «поле закрыто на статусе» — точный текст, подсветка полей и перечитка типов (#1978)', () => {
    const failure = createFailureOf(
      apiError(ErrorCode.STAGE_FIELD_READ_ONLY, { fields: ['cf.duration-1'] }),
    );
    expect(failure.message).toBe(errorMessages[ErrorCode.STAGE_FIELD_READ_ONLY]);
    expect([...failure.invalidKeys]).toEqual(['cf.duration-1']);
    expect(failure.refetchTypes).toBe(true);
  });

  it('422 атрибута — подсветка поля `cf.<id>`', () => {
    const failure = createFailureOf(
      apiError(ErrorCode.CUSTOM_FIELD_VALUE_INVALID, { issues: [{ fieldId: 'abc' }] }),
    );
    expect([...failure.invalidKeys]).toEqual(['cf.abc']);
    expect(failure.refetchTypes).toBe(false);
  });

  it('«где создаётся» — текст причины и перечитать типы (#665)', () => {
    for (const code of [
      ErrorCode.PROCESS_TYPE_NOT_ALLOWED_IN_PROJECT,
      ErrorCode.PROCESS_TYPE_PROJECT_REQUIRED,
      ErrorCode.PROCESS_TYPE_FOLDER_KIND_REQUIRED,
    ]) {
      const failure = createFailureOf(apiError(code));
      expect(failure.message).toBe(errorMessages[code]);
      expect(failure.refetchTypes).toBe(true);
    }
  });

  it('отказ перехода при создании в колонке — причина кнопки (#402)', () => {
    const failure = createFailureOf(
      apiError(ErrorCode.WORKFLOW_TRANSITION_BLOCKED, {
        reasons: [{ kind: 'no_open_subtasks', count: 1 }],
      }),
    );
    expect(failure.message).toContain('подзадач');
  });

  it('окно перехода при создании — инструкция без «откройте карточку»', () => {
    expect(createFailureOf(apiError(ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID)).message).toBe(
      ui.taskCreate.columnWindowRequired,
    );
  });

  it('устаревшее скрытое значение и прочие сбои — текстом', () => {
    expect(createFailureOf(apiError(ErrorCode.PROCESS_TYPE_PRESET_INVALID)).message).toBe(
      ui.taskCreate.presetInvalid,
    );
    expect(createFailureOf(new Error('network')).message).toBe(ui.taskCreate.submitFailed);
  });

  it('секретный проект: причина и список людей для баннера (#674)', () => {
    const failure = createFailureOf(
      apiError(ErrorCode.PROJECT_TASK_MEMBERS_INVALID, {
        projectId: 'p-1',
        userIds: ['u-1', 'u-2'],
      }),
    );
    expect(failure.message).toBe(ui.projects.secretMembersNoAccess);
    expect(failure.secretMembers).toEqual({ projectId: 'p-1', userIds: ['u-1', 'u-2'] });
  });

  it('secretMemberKeys подсвечивает поля с этими людьми (#674)', () => {
    expect(
      secretMemberKeys(
        {
          title: 'Задача',
          assigneeId: 'u-1',
          coexecutorIds: ['u-2'],
          observerIds: ['u-3'],
        },
        ['u-1', 'u-3'],
      ),
    ).toEqual(['assignee', 'observers']);
  });

  it('taskCreateSubmit при 422 STAGE_FIELD_READ_ONLY инвалидирует типы и resolve-creation (#1978)', () => {
    const invalidateQueries = vi.fn(async () => undefined);
    const setFailure = vi.fn();
    const setInvalidKeys = vi.fn();
    const create = {
      isPending: false,
      mutate: (_body: unknown, opts: { onError: (err: unknown) => void }) => {
        opts.onError(apiError(ErrorCode.STAGE_FIELD_READ_ONLY, { fields: ['cf.duration-1'] }));
      },
    };
    const handler = taskCreateSubmit({
      create: create as never,
      draft: { ...emptyDraft({}), title: 'Переработка' },
      prefill: {},
      form: defaultCreationForm('task'),
      canSubmit: true,
      setDraft: vi.fn(),
      setFailure,
      setInvalidKeys,
      queryClient: { invalidateQueries } as never,
      onClose: vi.fn(),
    });
    handler.submit();
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: automationKeys.types('exclude', 'task'),
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: workflowKeys.resolveCreationAll(),
    });
  });
});
