import { describe, expect, it } from 'vitest';
import { ErrorCode, Permission, type AuthUser, type FolderActionDef } from '@nodus/contracts';

import {
  assertFolderActionProjectActive,
  assertFolderActionStepsAllowed,
  checkFolderActionDeciders,
  folderActionFormPrefill,
  folderActionToTransitionForm,
  folderActionValidatorsDto,
  missingFolderActionFormItems,
} from './folder-action-helpers.js';

const USER_ID = '10000000-0000-4000-8000-000000000001';
const ROLE_ID = '20000000-0000-4000-8000-000000000001';
const CF_USER = '30000000-0000-4000-8000-000000000001';
const CF_TEXT = '30000000-0000-4000-8000-000000000002';
const ACTION_ID = '40000000-0000-4000-8000-000000000001';

function makeUser(permissions: Permission[] = []): AuthUser {
  return { id: USER_ID, permissions } as unknown as AuthUser;
}

function makeAction(overrides: Partial<FolderActionDef> = {}): FolderActionDef {
  return {
    id: ACTION_ID,
    name: 'Выпустить',
    display: 'primary',
    sortOrder: 0,
    rules: { deciders: [], conditions: [], validators: [], steps: [] },
    form: {
      enabled: true,
      title: 'Выпуск',
      fields: [{ field: `cf.${CF_TEXT}`, required: true }],
      comment: 'required',
      commentLabel: 'Причина',
    },
    ...overrides,
  };
}

describe('folder-action-helpers (#865)', () => {
  it('checkFolderActionDeciders покрывает пустой список, роли, права, сотрудников, поле и adminBypass', () => {
    const emptyCtx = {
      user: makeUser(),
      projectRoles: new Set<'manager' | 'assistant' | 'participant' | 'observer'>(),
      portalRoleIds: new Set<string>(),
      nodeCustomFields: {},
    };
    expect(checkFolderActionDeciders([], emptyCtx)).toEqual({ allowed: false, adminBypass: false });
    expect(
      checkFolderActionDeciders([], { ...emptyCtx, user: makeUser([Permission.PROJECT_MANAGE]) }),
    ).toEqual({ allowed: true, adminBypass: true });
    expect(
      checkFolderActionDeciders([], { ...emptyCtx, projectRoles: new Set(['manager']) }),
    ).toEqual({ allowed: true, adminBypass: false });

    expect(checkFolderActionDeciders([{ kind: 'project_viewers' }], emptyCtx)).toEqual({
      allowed: true,
      adminBypass: false,
    });
    expect(
      checkFolderActionDeciders([{ kind: 'portal_role', roleId: ROLE_ID }], {
        ...emptyCtx,
        portalRoleIds: new Set([ROLE_ID]),
      }),
    ).toEqual({ allowed: true, adminBypass: false });
    expect(
      checkFolderActionDeciders([{ kind: 'permission', permission: Permission.TASK_CREATE }], {
        ...emptyCtx,
        user: makeUser([Permission.TASK_CREATE]),
      }),
    ).toEqual({ allowed: true, adminBypass: false });
    expect(
      checkFolderActionDeciders([{ kind: 'employees', userIds: [USER_ID] }], emptyCtx),
    ).toEqual({ allowed: true, adminBypass: false });
    expect(
      checkFolderActionDeciders([{ kind: 'field', field: `cf.${CF_USER}` }], {
        ...emptyCtx,
        nodeCustomFields: { [CF_USER]: [USER_ID] },
      }),
    ).toEqual({ allowed: true, adminBypass: false });
    expect(
      checkFolderActionDeciders([{ kind: 'field', field: `cf.${CF_USER}` }], {
        ...emptyCtx,
        nodeCustomFields: { [CF_USER]: USER_ID },
      }),
    ).toEqual({ allowed: true, adminBypass: false });
    expect(
      checkFolderActionDeciders([{ kind: 'field', field: `cf.${CF_USER}` }], emptyCtx),
    ).toEqual({ allowed: false, adminBypass: false });
  });

  it('конвертирует форму в TransitionForm, строит валидаторы, prefill и проверяет обязательные поля', () => {
    const action = makeAction({
      rules: {
        deciders: [],
        conditions: [],
        validators: [
          {
            kind: 'formula',
            title: 'Не пусто',
            formula: { kind: 'literal', value: true },
            override: { mode: 'forbidden', extraUserIds: [] },
          },
        ],
        steps: [],
      },
    });
    const form = folderActionToTransitionForm(action);
    expect(form?.enabled).toBe(true);
    expect(form?.sections).toHaveLength(2);
    expect(
      folderActionToTransitionForm(
        makeAction({ form: { enabled: false, fields: [], comment: 'hidden' } }),
      ),
    ).toBeNull();
    expect(
      folderActionToTransitionForm(
        makeAction({ form: { enabled: true, fields: [], comment: 'hidden' } }),
      ),
    ).toBeNull();

    const validators = folderActionValidatorsDto(action);
    expect(validators).toHaveLength(2);
    expect(validators[1]).toEqual({ kind: 'fields_required', fields: [`cf.${CF_TEXT}`] });

    expect(folderActionFormPrefill(action, { [CF_TEXT]: 'Готово' })).toEqual({
      [`cf.${CF_TEXT}`]: 'Готово',
    });
    expect(folderActionFormPrefill(action, {})).toBeUndefined();

    expect(missingFolderActionFormItems(action, {}, {}, '')).toEqual(['comment', `cf.${CF_TEXT}`]);
    expect(missingFolderActionFormItems(action, { [CF_TEXT]: 'Ок' }, {}, 'Комментарий')).toEqual(
      [],
    );

    expect(() =>
      assertFolderActionStepsAllowed(ACTION_ID, action, { 'scheme_edge:e1': { items: [] } }, [
        'scheme_edge:e1',
      ]),
    ).not.toThrow();
    expect(() =>
      assertFolderActionStepsAllowed(ACTION_ID, action, { 'scheme_edge:fake': {} }, [
        'scheme_edge:e1',
      ]),
    ).toThrow();
    expect(() =>
      assertFolderActionProjectActive(
        { id: 'p1', visibility: 'secret', archivedAt: null, status: 'active' },
        new Set(),
        makeUser(),
      ),
    ).toThrow();
    expect(() =>
      assertFolderActionProjectActive(
        { id: 'p1', visibility: 'open', archivedAt: new Date(), status: 'archived' },
        new Set(['manager']),
        makeUser(),
      ),
    ).toThrow(expect.objectContaining({ code: ErrorCode.VALIDATION_FAILED }));
  });
});
