import { describe, expect, it } from 'vitest';
import type { WorkflowStartBranch } from '@nodus/contracts';

import '../../mocks/data/custom-fields.js';
import { demoCreationResolver, matchDemoStartBranch } from './formula-creation-resolver.js';

/** Юнит-тесты мок-резолвера создания и сопоставления веток старта (#1808). */

describe('formula-creation-resolver: контекст места и matchDemoStartBranch', () => {
  it('возвращает null для неизвестного родителя, папки или проекта', () => {
    expect(
      demoCreationResolver({ hostKind: 'task', parentId: '00000000-0000-4000-8000-00000000dead' }),
    ).toBeNull();
    expect(
      demoCreationResolver({ hostKind: 'task', nodeId: '00000000-0000-4000-8000-00000000dead' }),
    ).toBeNull();
    expect(
      demoCreationResolver({ hostKind: 'task', projectId: '00000000-0000-4000-8000-00000000dead' }),
    ).toBeNull();
  });

  it('строит резолвер для project/letter/registry_row и оценивает pre-open ветки старта', () => {
    const taskResolver = demoCreationResolver({ hostKind: 'task' });
    expect(taskResolver).not.toBeNull();
    expect(demoCreationResolver({ hostKind: 'project' })).not.toBeNull();
    expect(demoCreationResolver({ hostKind: 'letter' })).not.toBeNull();
    expect(demoCreationResolver({ hostKind: 'registry_row' })).not.toBeNull();

    const branches: WorkflowStartBranch[] = [
      {
        id: 'b-self',
        name: 'По полю заявки',
        toStageId: 's2',
        condition: {
          kind: 'op',
          op: 'eq',
          args: [
            { kind: 'system', source: { kind: 'self' }, entity: 'task', key: 'priority' },
            { kind: 'literal', value: 'high' },
          ],
        },
        formMode: 'shared',
        form: null,
      },
      {
        id: 'b-ok',
        name: 'Pre-open',
        toStageId: 's3',
        condition: { kind: 'literal', value: true },
        formMode: 'shared',
        form: null,
      },
    ];
    expect(matchDemoStartBranch([], taskResolver!)).toBeNull();
    expect(matchDemoStartBranch(branches, taskResolver!, { preOpenOnly: true })?.id).toBe('b-ok');
  });
});
