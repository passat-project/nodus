import type { FormEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { CreationForm, TaskListItem } from '@nodus/contracts';

import { makeTaskCreateFileActions } from './use-task-create-auto-prefill.js';

const FORM: CreationForm = { fields: [], chips: ['files'] };
const TASK = { id: 'task-1', number: 1, title: 'Задача' } as unknown as TaskListItem;

describe('makeTaskCreateFileActions (#495)', () => {
  it('обрабатывает requestClose, goNextPage и resolveSubmit при частичном сбое и на шагах формы', async () => {
    const onCreated = vi.fn();
    const onClose = vi.fn();
    const setCloseConfirm = vi.fn();
    const setInvalidKeys = vi.fn();
    const setPageIndex = vi.fn();
    const uploadToTask = vi.fn(async () => true);

    const actions = makeTaskCreateFileActions({
      createFiles: {
        createdTask: TASK,
        uploading: false,
        files: [],
        inlineError: null,
        addFiles: vi.fn(),
        removeFile: vi.fn(),
        uploadToTask,
      },
      onCreated,
      onClose,
      preview: false,
      dirty: true,
      createPending: false,
      setCloseConfirm,
      shownType: { id: 't1' },
      safePageIndex: 0,
      pagesCount: 2,
      form: FORM,
      pageForm: FORM,
      draft: {
        title: '',
        typeId: 't1',
        nodeId: null,
        values: {},
        checklist: [],
        plannedMinutes: null,
      },
      setInvalidKeys,
      setPageIndex,
    });

    actions.requestClose();
    expect(onCreated).toHaveBeenCalledWith(TASK);
    expect(onClose).toHaveBeenCalledTimes(1);

    const preventDefault = vi.fn();
    actions.resolveSubmit(
      true,
      false,
      vi.fn(),
      vi.fn(),
    )({ preventDefault } as unknown as FormEvent);
    expect(preventDefault).toHaveBeenCalled();
    expect(uploadToTask).toHaveBeenCalledWith(TASK);

    // Пустое название блокирует переход на следующий шаг.
    actions.goNextPage();
    expect(setPageIndex).not.toHaveBeenCalled();

    // Без созданной задачи и с грязной формой requestClose открывает подтверждение.
    const dirtyActions = makeTaskCreateFileActions({
      createFiles: {
        createdTask: null,
        uploading: false,
        files: [],
        inlineError: null,
        addFiles: vi.fn(),
        removeFile: vi.fn(),
        uploadToTask,
      },
      onCreated,
      onClose,
      preview: false,
      dirty: true,
      createPending: false,
      setCloseConfirm,
      shownType: { id: 't1' },
      safePageIndex: 0,
      pagesCount: 2,
      form: FORM,
      pageForm: FORM,
      draft: {
        title: 'Готово',
        typeId: 't1',
        nodeId: null,
        values: {},
        checklist: [],
        plannedMinutes: null,
      },
      setInvalidKeys,
      setPageIndex,
    });
    dirtyActions.requestClose();
    expect(setCloseConfirm).toHaveBeenCalledWith(true);

    const submit = vi.fn();
    const fixAndCreate = vi.fn();
    expect(dirtyActions.resolveSubmit(true, true, fixAndCreate, submit)).toBe(fixAndCreate);
    expect(dirtyActions.resolveSubmit(true, false, fixAndCreate, submit)).toBe(submit);
    dirtyActions.resolveSubmit(
      false,
      false,
      fixAndCreate,
      submit,
    )({
      preventDefault: vi.fn(),
    } as unknown as FormEvent);
    expect(setPageIndex).toHaveBeenCalledWith(1);
  });
});
