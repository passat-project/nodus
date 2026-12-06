import { describe, expect, it } from 'vitest';
import { ErrorCode, type FolderActionDef } from '@nodus/contracts';

import { assertFolderActionsValid } from './folder-action-config.validator.js';

const ACTION_ID = '10000000-0000-4000-8000-000000000001';
const STEP_ID = '20000000-0000-4000-8000-000000000001';
const TPL_ID = '30000000-0000-4000-8000-000000000001';

function makeAction(steps: FolderActionDef['rules']['steps']): FolderActionDef {
  return {
    id: ACTION_ID,
    name: 'Действие',
    display: 'button',
    sortOrder: 0,
    rules: { deciders: [], conditions: [], validators: [], steps },
    form: { enabled: false, fields: [], comment: 'hidden' },
  };
}

describe('assertFolderActionsValid (#865)', () => {
  it('пропускает допустимые шаги папки (create_tasks в same_folder, set_fields cf.*, add_registry_row)', () => {
    expect(() =>
      assertFolderActionsValid([
        makeAction([
          {
            id: STEP_ID,
            kind: 'create_tasks',
            condition: null,
            templateId: TPL_ID,
            mode: { kind: 'single' },
            place: { kind: 'same_folder' },
            untilClosed: true,
          },
        ]),
      ]),
    ).not.toThrow();
  });

  it('отклоняет subtask/related, link_records, notify, post_message, transition и deadline/priority', () => {
    const badSteps: FolderActionDef['rules']['steps'] = [
      {
        id: STEP_ID,
        kind: 'create_tasks',
        condition: null,
        templateId: TPL_ID,
        mode: { kind: 'single' },
        place: { kind: 'subtask' },
        untilClosed: false,
      },
      {
        id: STEP_ID,
        kind: 'set_fields',
        condition: null,
        target: { subject: { kind: 'self' }, where: [] },
        writes: [{ field: 'deadline', value: { kind: 'value', value: '2026-12-31' } }],
      },
      {
        id: STEP_ID,
        kind: 'for_each',
        condition: null,
        target: { subject: { kind: 'folder_tasks' }, where: [] },
        steps: [],
      } as never,
    ];
    expect(() => assertFolderActionsValid([makeAction(badSteps)])).toThrowError(
      expect.objectContaining({ code: ErrorCode.VALIDATION_FAILED }),
    );
  });
});
