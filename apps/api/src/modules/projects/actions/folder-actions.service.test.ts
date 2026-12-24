import { describe, expect, it } from 'vitest';
import { ErrorCode, PROJECT_EVENTS } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  ACTION_ID,
  EXTRA_FIELD_ID,
  FIELD_ID,
  MANAGER_ID,
  NODE_ID,
  PROJECT_ID,
  adminUser,
  makeKind,
  managerUser,
  otherUser,
  setupFolderActionsTest,
} from './folder-actions-test.helpers.js';

describe('FolderActionsService (#865, security & execution)', () => {
  it('неуполномоченный сотрудник не видит действие и получает 403 при прямом вызове', async () => {
    const { service, workflowBridge } = setupFolderActionsTest();
    const list = await service.available(otherUser, PROJECT_ID, NODE_ID);
    expect(list.actions).toEqual([]);

    await expect(
      service.execute(otherUser, PROJECT_ID, NODE_ID, ACTION_ID, {}),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED });
    expect(workflowBridge.runNodeActionSteps).not.toHaveBeenCalled();
  });

  it('чужой пользователь без доступа к проекту получает 404 (без оракула)', async () => {
    const { service, projects } = setupFolderActionsTest();
    projects.assertVisible.mockRejectedValueOnce(DomainException.notFound('Project not found'));
    await expect(service.available(otherUser, PROJECT_ID, NODE_ID)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('обязательные поля и комментарий окна проверяются сервером (422), а чужие поля игнорируются', async () => {
    const { service, writer, eventBus, indicatorRecalc } = setupFolderActionsTest();

    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {}),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID });

    const res = await service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
      form: {
        comment: 'В проверку',
        fields: { customFields: { [FIELD_ID]: 'v1', [EXTRA_FIELD_ID]: 'hack' } },
      },
    });
    expect(res.adminBypass).toBe(false);
    expect(res.createdTaskIds).toEqual(['70000000-0000-4000-8000-000000000001']);
    // Записано ТОЛЬКО разрешённое окном поле через writeNodeUserPatch (без trusted:true); EXTRA_FIELD_ID отброшен.
    expect(writer.writeNodeUserPatch).toHaveBeenCalledTimes(1);
    expect(writer.writeNodeUserPatch).toHaveBeenCalledWith({}, managerUser, PROJECT_ID, NODE_ID, {
      [FIELD_ID]: 'v1',
    });
    expect(indicatorRecalc.recalcNode).toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      PROJECT_EVENTS.NODE_ACTION_EXECUTED,
      expect.objectContaining({
        projectId: PROJECT_ID,
        nodeId: NODE_ID,
        actionId: ACTION_ID,
        comment: 'В проверку',
      }),
      expect.objectContaining({
        actorId: MANAGER_ID,
        aggregateType: 'project',
        aggregateId: PROJECT_ID,
      }),
    );
  });

  it('администратор с project.manage может нажать действие с пометкой adminBypass в истории', async () => {
    const { service, eventBus } = setupFolderActionsTest(
      makeKind({ form: { enabled: false, fields: [], comment: 'hidden' } }),
    );
    const res = await service.execute(adminUser, PROJECT_ID, NODE_ID, ACTION_ID, {});
    expect(res.adminBypass).toBe(true);
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      PROJECT_EVENTS.NODE_ACTION_EXECUTED,
      expect.objectContaining({ adminBypass: true }),
      expect.anything(),
    );
  });
});
