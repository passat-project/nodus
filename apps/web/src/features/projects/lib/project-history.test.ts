import { ui, type ProjectHistoryEntry } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { projectHistoryTitle } from './project-history.js';

function baseEntry(overrides: Partial<ProjectHistoryEntry>): ProjectHistoryEntry {
  return {
    id: 'e1',
    kind: 'created',
    createdAt: '2026-12-07T00:00:00.000Z',
    actor: null,
    status: null,
    reason: null,
    visibility: null,
    automatic: false,
    name: null,
    fields: [],
    users: [],
    members: [],
    ...overrides,
  };
}

describe('projectHistoryTitle (#856)', () => {
  const fieldLabel = (f: string) => f;

  it('форматирует смену стадии, действие, архивацию и возврат из архива', () => {
    expect(
      projectHistoryTitle(
        baseEntry({
          kind: 'stage_changed',
          transitionName: 'В проектирование',
          fromStageName: 'Подготовка',
          toStageName: 'Проектирование',
        }),
        fieldLabel,
      ),
    ).toBe('В проектирование: Подготовка → Проектирование');

    expect(
      projectHistoryTitle(
        baseEntry({ kind: 'stage_changed', toStageName: 'Завершён' }),
        fieldLabel,
      ),
    ).toContain('Завершён');

    expect(
      projectHistoryTitle(
        baseEntry({ kind: 'action_pressed', actionName: 'Уведомить' }),
        fieldLabel,
      ),
    ).toContain('Уведомить');

    expect(projectHistoryTitle(baseEntry({ kind: 'archived' }), fieldLabel)).toBe(
      ui.projects.history.archived,
    );
    expect(projectHistoryTitle(baseEntry({ kind: 'unarchived' }), fieldLabel)).toBe(
      ui.projects.history.unarchived,
    );
  });
});
