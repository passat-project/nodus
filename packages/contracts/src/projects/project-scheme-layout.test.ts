import { describe, expect, it } from 'vitest';

import {
  projectSchemeDocumentSchema,
  type ProjectSchemeDocument,
} from './project-scheme.schemas.js';
import {
  extractProjectSchemeLayoutPatch,
  mergeProjectSchemeLayout,
  projectSchemeLayoutPatchSchema,
  projectSchemeStructureKey,
} from './project-scheme-layout.js';

const baseScheme = (): ProjectSchemeDocument => ({
  areas: [
    {
      id: 'a1',
      treeNodeId: 'tn-1',
      condition: null,
      collapsed: false,
      position: { x: 100, y: 100 },
      width: 288,
      height: 180,
    },
  ],
  cards: [
    {
      id: 'c1',
      areaId: 'a1',
      typeId: '00000000-0000-4000-8000-000000000001',
      name: 'КЖ',
      title: { kind: 'literal', value: 'КЖ' },
      description: null,
      fields: [],
      deadline: { kind: 'none' },
      assignee: { kind: 'project_role', role: 'manager' },
      createdBy: 'scheme',
      quantity: { kind: 'single' },
      place: 'area_folder',
      joinMode: 'all',
      condition: null,
      enabled: true,
      portsCollapsed: true,
      position: { x: 24, y: 60 },
    },
  ],
  edges: [
    {
      id: 'e1',
      mode: 'auto',
      source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
      target: { kind: 'project_transition', transitionId: 'tr-1' },
      enabled: true,
      targetHandle: 'b2',
      labelT: 0.5,
    },
  ],
  milestones: [],
});

describe('project-scheme-layout (#1376)', () => {
  it('projectSchemeStructureKey игнорирует чисто визуальные сдвиги, но реагирует на areaId и структуру', () => {
    const base = baseScheme();
    const moved: ProjectSchemeDocument = {
      ...base,
      areas: [{ ...base.areas[0]!, position: { x: 300, y: 250 }, collapsed: true }],
      cards: [{ ...base.cards[0]!, position: { x: 50, y: 90 }, portsCollapsed: false }],
      edges: [{ ...base.edges[0]!, labelT: 0.8, waypoints: [{ x: 140, y: 80 }] }],
    };
    expect(projectSchemeStructureKey(moved)).toBe(projectSchemeStructureKey(base));

    // Смена areaId — бизнес-изменение!
    const reparented: ProjectSchemeDocument = {
      ...base,
      cards: [{ ...base.cards[0]!, areaId: null }],
    };
    expect(projectSchemeStructureKey(reparented)).not.toBe(projectSchemeStructureKey(base));
  });

  it('extractProjectSchemeLayoutPatch извлекает только дифф существующих элементов и пропускает смену areaId', () => {
    const base = baseScheme();
    expect(extractProjectSchemeLayoutPatch(base, base)).toBeNull();

    const moved: ProjectSchemeDocument = {
      ...base,
      areas: [{ ...base.areas[0]!, position: { x: 220, y: 140 } }],
      cards: [{ ...base.cards[0]!, position: { x: 44, y: 80 } }],
      edges: [{ ...base.edges[0]!, waypoints: [{ x: 150, y: 60 }], curve: 'bezier' }],
    };
    const patch = extractProjectSchemeLayoutPatch(moved, base);
    expect(patch).toEqual({
      areas: { a1: { position: { x: 220, y: 140 } } },
      cards: { c1: { position: { x: 44, y: 80 } } },
      edges: { e1: { waypoints: [{ x: 150, y: 60 }], curve: 'bezier' } },
    });
    expect(projectSchemeLayoutPatchSchema.safeParse(patch).success).toBe(true);
    const mergedBezier = mergeProjectSchemeLayout(base, patch!);
    expect(mergedBezier.edges[0]?.curve).toBe('bezier');
    expect(
      mergeProjectSchemeLayout(mergedBezier, {
        areas: {},
        cards: {},
        edges: { e1: { curve: 'orthogonal' } },
      }).edges[0]?.curve,
    ).toBeUndefined();

    // Если карточка сменила areaId — её новая позиция НЕ уезжает отдельным layout-патчем.
    const movedOut: ProjectSchemeDocument = {
      ...base,
      cards: [{ ...base.cards[0]!, areaId: null, position: { x: 500, y: 300 } }],
    };
    expect(extractProjectSchemeLayoutPatch(movedOut, base)).toBeNull();
  });

  it('mergeProjectSchemeLayout обновляет только визуальные поля и игнорирует неизвестные id', () => {
    const base = baseScheme();
    const merged = mergeProjectSchemeLayout(base, {
      areas: {
        a1: { position: { x: 220, y: 140 }, collapsed: true },
        unknown: { collapsed: true },
      },
      cards: { c1: { position: { x: 44, y: 80 } } },
      edges: { e1: { labelT: null, waypoints: [{ x: 120, y: 40 }] } },
    });
    expect(merged.areas[0]).toMatchObject({
      id: 'a1',
      treeNodeId: 'tn-1',
      position: { x: 220, y: 140 },
      collapsed: true,
    });
    expect(merged.cards[0]).toMatchObject({ id: 'c1', areaId: 'a1', position: { x: 44, y: 80 } });
    expect(merged.edges[0]?.labelT).toBeUndefined();
    expect(merged.edges[0]?.waypoints).toEqual([{ x: 120, y: 40 }]);
  });

  it('projectSchemeLayoutPatchSchema синхронизирован с границами width/height projectSchemeAreaSchema', () => {
    // Границы 160..4000 и 100..4000 проходят валидацию и дают валидный документ схемы.
    const valid = projectSchemeLayoutPatchSchema.safeParse({
      areas: { a1: { width: 160, height: 100 }, a2: { width: 4000, height: 4000 } },
      cards: {},
      edges: {},
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      const merged = mergeProjectSchemeLayout(baseScheme(), valid.data);
      expect(projectSchemeDocumentSchema.safeParse(merged).success).toBe(true);
    }

    // Заниженные или завышенные габариты отклоняются, чтобы не ломать projectSchemeOf().
    expect(
      projectSchemeLayoutPatchSchema.safeParse({
        areas: { a1: { width: 120, height: 100 } },
        cards: {},
        edges: {},
      }).success,
    ).toBe(false);
    expect(
      projectSchemeLayoutPatchSchema.safeParse({
        areas: { a1: { width: 160, height: 40 } },
        cards: {},
        edges: {},
      }).success,
    ).toBe(false);
    expect(
      projectSchemeLayoutPatchSchema.safeParse({
        areas: { a1: { width: 4001, height: 100 } },
        cards: {},
        edges: {},
      }).success,
    ).toBe(false);
  });
});
