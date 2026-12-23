import { describe, expect, it } from 'vitest';
import type { NodeKind, ProcessType, ProjectType } from '@nodus/contracts';

import { filterUnifiedTypes } from './unified-type-filter.js';

describe('filterUnifiedTypes — автосмена раскладки (#1807)', () => {
  it('находит типы процессов, проектов и видов папок при ошибочной раскладке', () => {
    const projectTypes = [{ id: 'p1', name: 'Договор', archivedAt: null }] as ProjectType[];
    const processTypes = [
      { id: 't1', name: 'Задание смежнику', category: 'task', archivedAt: null },
    ] as ProcessType[];
    const kinds = [{ id: 'k1', name: 'Комплект Nodus', archivedAt: null }] as NodeKind[];

    const byEnToRu = filterUnifiedTypes(projectTypes, processTypes, kinds, 'ljujdjh');
    expect(byEnToRu.aliveProjects.map((p) => p.id)).toEqual(['p1']);
    expect(byEnToRu.aliveTasks).toEqual([]);

    const byRuToEn = filterUnifiedTypes(projectTypes, processTypes, kinds, 'тщвгы');
    expect(byRuToEn.aliveKinds.map((k) => k.id)).toEqual(['k1']);
  });
});
