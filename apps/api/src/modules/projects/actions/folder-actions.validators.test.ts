import { describe, expect, it } from 'vitest';
import { ErrorCode, PROJECT_EVENTS } from '@nodus/contracts';

import {
  ACTION_ID,
  FIELD_ID,
  NODE_ID,
  PROJECT_ID,
  makeKind,
  managerUser,
  setupFolderActionsTest,
} from './folder-actions-test.helpers.js';

describe('FolderActionsService (#865, validators, conditions & steps)', () => {
  it('conditions проверяются ДО writeNodeUserPatch, а validators — ПОСЛЕ в той же tx', async () => {
    const { service, writer, workflowBridge } = setupFolderActionsTest();
    const order: string[] = [];
    workflowBridge.evaluateActionConditions.mockImplementationOnce(async () => {
      order.push('conditions');
      return true;
    });
    writer.writeNodeUserPatch.mockImplementationOnce(async () => {
      order.push('writeNodeUserPatch');
      return true;
    });
    workflowBridge.evaluateActionValidators.mockImplementationOnce(async () => {
      order.push('validators');
      return { blockedBy: [], canOverride: false, overrideForbidden: false };
    });

    await service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
      form: {
        comment: 'Готово',
        fields: { customFields: { [FIELD_ID]: 'v1' } },
      },
    });
    expect(order).toEqual(['conditions', 'writeNodeUserPatch', 'validators']);

    // Если conditions вернули false, запись полей и валидаторы не выполняются.
    workflowBridge.evaluateActionConditions.mockResolvedValueOnce(false);
    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
        form: {
          comment: 'Готово',
          fields: { customFields: { [FIELD_ID]: 'v1' } },
        },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED });
    expect(writer.writeNodeUserPatch).toHaveBeenCalledTimes(1);
    expect(workflowBridge.evaluateActionValidators).toHaveBeenCalledTimes(1);
  });

  it('блокировка валидатором даёт 409; запрет обхода — 403', async () => {
    const { service, workflowBridge } = setupFolderActionsTest(
      makeKind({ form: { enabled: false, fields: [], comment: 'hidden' } }),
    );
    workflowBridge.evaluateActionValidators.mockResolvedValueOnce({
      blockedBy: [{ kind: 'formula', title: 'Не готово' } as never],
      canOverride: false,
      overrideForbidden: false,
    });
    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {}),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_TRANSITION_BLOCKED });

    workflowBridge.evaluateActionValidators.mockResolvedValueOnce({
      blockedBy: [{ kind: 'formula', title: 'Запрет' } as never],
      canOverride: false,
      overrideForbidden: true,
    });
    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
        override: true,
        reason: 'Срочно',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_GATE_OVERRIDE_FORBIDDEN });
  });

  it('архивный проект: available пуст, execute отклоняется (422); overrideReason пишется отдельно', async () => {
    const { service, projectsRepo, workflowBridge, eventBus } = setupFolderActionsTest(
      makeKind({ form: { enabled: true, fields: [], comment: 'optional' } }),
    );
    const archived = {
      id: PROJECT_ID,
      managerId: managerUser.id,
      visibility: 'open',
      status: 'archived',
    };
    projectsRepo.findById.mockResolvedValueOnce(archived);
    expect(await service.available(managerUser, PROJECT_ID, NODE_ID)).toEqual({ actions: [] });

    projectsRepo.findById.mockResolvedValueOnce(archived);
    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {}),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    workflowBridge.evaluateActionValidators.mockResolvedValueOnce({
      blockedBy: [{ kind: 'formula', title: 'Не проверено' } as never],
      canOverride: true,
      overrideForbidden: false,
    });
    await service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
      override: true,
      reason: 'Согласовано ГИП',
      form: { comment: 'Комментарий окна' },
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      PROJECT_EVENTS.NODE_ACTION_EXECUTED,
      expect.objectContaining({
        comment: 'Комментарий окна',
        overrideReason: 'Согласовано ГИП',
        overriddenGates: ['Не проверено'],
      }),
      expect.anything(),
    );
  });

  it('form.steps: неизвестный или не-интерактивный шаг отклоняется 422, интерактивный проходит (#1109)', async () => {
    const notifyStep = {
      kind: 'notify' as const,
      id: 'notify-1',
      condition: null,
      recipients: [{ kind: 'project_role' as const, role: 'manager' as const }],
      text: { kind: 'text' as const, text: 'Готово' },
    };
    const createStep = {
      kind: 'create_tasks' as const,
      id: 'create-1',
      condition: null,
      templateId: '',
      place: { kind: 'same_folder' as const },
      mode: { kind: 'single' as const },
      untilClosed: true,
      form: false,
    };
    const { service, workflowBridge } = setupFolderActionsTest(
      makeKind({
        form: { enabled: false, fields: [], comment: 'hidden' },
        rules: {
          deciders: [{ kind: 'project_role', role: 'manager' }],
          conditions: [],
          validators: [],
          steps: [notifyStep, createStep],
        },
      }),
    );

    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
        form: { steps: { 'notify-1': {}, ghost: {} } },
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      httpStatus: 422,
      details: { actionId: ACTION_ID, missing: [], unexpected: ['steps.notify-1', 'steps.ghost'] },
    });
    expect(workflowBridge.runNodeActionSteps).not.toHaveBeenCalled();

    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
        form: { steps: { 'create-1': {} } },
      }),
    ).resolves.toMatchObject({ adminBypass: false });
    expect(workflowBridge.runNodeActionSteps).toHaveBeenCalledTimes(1);
  });
});
