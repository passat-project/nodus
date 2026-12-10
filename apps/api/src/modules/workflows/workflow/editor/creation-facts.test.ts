import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CREATION_SCOPE, type CreationForm } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { UserProfileReader } from '../../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectReader } from '../../../projects/ports/project-reader.port.js';
import { creationFactsOf, presetProjectIdOf } from './creation-facts.js';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const TYPE_ALLOWED = '22222222-2222-4222-8222-222222222222';
const TYPE_EXCLUDED = '33333333-3333-4333-8333-333333333333';
const TX = {} as TransactionClient;

/** Создаёт форму с единственным скрытым пресетом поля «Проект». */
function formWithProject(preset: string): CreationForm {
  return {
    fields: [{ key: 'project', label: null, required: false, preset }],
    chips: [],
  };
}

/** Создаёт минимальные стабы реестра атрибутов, профилей и ридера проектов. */
function makeDeps(opts: {
  attachable?: boolean;
  projectType?: { id: string; name: string } | null;
}) {
  const registry = { definitions: vi.fn(async () => []) } as unknown as CustomFieldRegistry;
  const profiles = {
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
  } as unknown as UserProfileReader;
  const projects = {
    assertProjectAttachable: vi.fn(async () => {
      if (opts.attachable === false) throw new Error('archived');
    }),
    projectTypeOf: vi.fn(async () =>
      opts.projectType === undefined ? { id: TYPE_ALLOWED, name: 'Переработки' } : opts.projectType,
    ),
  } as unknown as ProjectReader;
  return { registry, profiles, projects };
}

describe('creationFactsOf — проверка пресета поля «Проект» (#1390)', () => {
  it('presetProjectIdOf извлекает UUID скрытого проекта или возвращает null', () => {
    expect(presetProjectIdOf(formWithProject(PROJECT_ID))).toBe(PROJECT_ID);
    expect(presetProjectIdOf(formWithProject(''))).toBeNull();
    expect(presetProjectIdOf(null)).toBeNull();
  });

  it('живой и разрешённый по creationScope проект попадает в activeProjectIds', async () => {
    const { registry, profiles, projects } = makeDeps({});
    const facts = await creationFactsOf(registry, profiles, formWithProject(PROJECT_ID), TX, {
      projects,
      creationScopes: [{ ...DEFAULT_CREATION_SCOPE, excludedProjectTypeIds: [TYPE_EXCLUDED] }],
    });
    expect(facts.activeProjectIds).toEqual(new Set([PROJECT_ID]));
  });

  it('архивный или несуществующий проект даёт пустой activeProjectIds', async () => {
    const { registry, profiles, projects } = makeDeps({ attachable: false });
    const facts = await creationFactsOf(registry, profiles, formWithProject(PROJECT_ID), TX, {
      projects,
      creationScopes: [DEFAULT_CREATION_SCOPE],
    });
    expect(facts.activeProjectIds).toEqual(new Set());
  });

  it('проект с исключённым в «Где создаётся» типом даёт пустой activeProjectIds', async () => {
    const { registry, profiles, projects } = makeDeps({
      projectType: { id: TYPE_EXCLUDED, name: 'Договор' },
    });
    const facts = await creationFactsOf(registry, profiles, formWithProject(PROJECT_ID), TX, {
      projects,
      creationScopes: [{ ...DEFAULT_CREATION_SCOPE, excludedProjectTypeIds: [TYPE_EXCLUDED] }],
    });
    expect(facts.activeProjectIds).toEqual(new Set());
  });

  it('при выключенном модуле проектов (projectType === null) проверка нейтральна (I10)', async () => {
    const { registry, profiles, projects } = makeDeps({ projectType: null });
    const facts = await creationFactsOf(registry, profiles, formWithProject(PROJECT_ID), TX, {
      projects,
      creationScopes: [{ ...DEFAULT_CREATION_SCOPE, excludedProjectTypeIds: [TYPE_EXCLUDED] }],
    });
    expect(facts.activeProjectIds).toEqual(new Set([PROJECT_ID]));
  });
});
