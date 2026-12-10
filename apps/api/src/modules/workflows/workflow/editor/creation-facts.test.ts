import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CREATION_SCOPE, ErrorCode, type CreationForm } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { UserProfileReader } from '../../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectActor, ProjectReader } from '../../../projects/ports/project-reader.port.js';
import { creationFactsOf, presetProjectIdOf } from './creation-facts.js';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const TYPE_ALLOWED = '22222222-2222-4222-8222-222222222222';
const TYPE_EXCLUDED = '33333333-3333-4333-8333-333333333333';
const ACTOR: ProjectActor = { id: '44444444-4444-4444-8444-444444444444', permissions: [] };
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
  visibleError?: Error;
  projectType?: { id: string; name: string } | null;
}) {
  const registry = { definitions: vi.fn(async () => []) } as unknown as CustomFieldRegistry;
  const profiles = {
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
  } as unknown as UserProfileReader;
  const projects = {
    assertTaskProjectVisible: vi.fn(async () => {
      if (opts.visibleError) throw opts.visibleError;
    }),
    projectTypeOf: vi.fn(async () =>
      opts.projectType === undefined ? { id: TYPE_ALLOWED, name: 'Переработки' } : opts.projectType,
    ),
  } as unknown as ProjectReader;
  return { registry, profiles, projects };
}

describe('creationFactsOf — проверка пресета поля «Проект» (#1390)', () => {
  it('presetProjectIdOf извлекает валидный UUID скрытого проекта или возвращает null', () => {
    expect(presetProjectIdOf(formWithProject(PROJECT_ID))).toBe(PROJECT_ID);
    expect(presetProjectIdOf(formWithProject('not-a-uuid'))).toBeNull();
    expect(presetProjectIdOf(formWithProject(''))).toBeNull();
    expect(presetProjectIdOf(null)).toBeNull();
  });

  it('живой видимый актёру и разрешённый по creationScope проект попадает в activeProjectIds', async () => {
    const { registry, profiles, projects } = makeDeps({});
    const facts = await creationFactsOf(registry, profiles, formWithProject(PROJECT_ID), TX, {
      category: 'task',
      actor: ACTOR,
      projects,
      creationScopes: [{ ...DEFAULT_CREATION_SCOPE, excludedProjectTypeIds: [TYPE_EXCLUDED] }],
    });
    expect(facts.activeProjectIds).toEqual(new Set([PROJECT_ID]));
    expect(projects.assertTaskProjectVisible).toHaveBeenCalledWith(ACTOR, PROJECT_ID, TX);
  });

  it('архивный, невидимый секретный или несуществующий проект (DomainException) даёт пустой activeProjectIds', async () => {
    const { registry, profiles, projects } = makeDeps({
      visibleError: new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available'),
    });
    const facts = await creationFactsOf(registry, profiles, formWithProject(PROJECT_ID), TX, {
      category: 'task',
      actor: ACTOR,
      projects,
      creationScopes: [DEFAULT_CREATION_SCOPE],
    });
    expect(facts.activeProjectIds).toEqual(new Set());
  });

  it('не-доменная системная ошибка БД не проглатывается, а пробрасывается наверх', async () => {
    const { registry, profiles, projects } = makeDeps({
      visibleError: new Error('db connection lost'),
    });
    await expect(
      creationFactsOf(registry, profiles, formWithProject(PROJECT_ID), TX, {
        category: 'task',
        actor: ACTOR,
        projects,
        creationScopes: [DEFAULT_CREATION_SCOPE],
      }),
    ).rejects.toThrow('db connection lost');
  });

  it('не-UUID строка в пресете не обращается к БД (исключён аборт транзакции 22P02)', async () => {
    const { registry, profiles, projects } = makeDeps({});
    const facts = await creationFactsOf(registry, profiles, formWithProject('not-a-uuid'), TX, {
      category: 'task',
      actor: ACTOR,
      projects,
      creationScopes: [DEFAULT_CREATION_SCOPE],
    });
    expect(facts.activeProjectIds).toBeUndefined();
    expect(projects.assertTaskProjectVisible).not.toHaveBeenCalled();
  });

  it('для маршрута проекта (category=project) пресет project не проверяется в БД (без оракула)', async () => {
    const { registry, profiles, projects } = makeDeps({});
    const facts = await creationFactsOf(registry, profiles, formWithProject(PROJECT_ID), TX, {
      category: 'project',
      actor: ACTOR,
      projects,
    });
    expect(facts.activeProjectIds).toBeUndefined();
    expect(projects.assertTaskProjectVisible).not.toHaveBeenCalled();
  });

  it('без actor проверка пресета project закрывается fail-closed (пустой Set)', async () => {
    const { registry, profiles, projects } = makeDeps({});
    const facts = await creationFactsOf(registry, profiles, formWithProject(PROJECT_ID), TX, {
      category: 'task',
      projects,
    });
    expect(facts.activeProjectIds).toEqual(new Set());
    expect(projects.assertTaskProjectVisible).not.toHaveBeenCalled();
  });

  it('проект с исключённым в «Где создаётся» типом даёт пустой activeProjectIds', async () => {
    const { registry, profiles, projects } = makeDeps({
      projectType: { id: TYPE_EXCLUDED, name: 'Договор' },
    });
    const facts = await creationFactsOf(registry, profiles, formWithProject(PROJECT_ID), TX, {
      category: 'task',
      actor: ACTOR,
      projects,
      creationScopes: [{ ...DEFAULT_CREATION_SCOPE, excludedProjectTypeIds: [TYPE_EXCLUDED] }],
    });
    expect(facts.activeProjectIds).toEqual(new Set());
  });

  it('при выключенном модуле проектов (projectType === null) проверка нейтральна (I10)', async () => {
    const { registry, profiles, projects } = makeDeps({ projectType: null });
    const facts = await creationFactsOf(registry, profiles, formWithProject(PROJECT_ID), TX, {
      category: 'task',
      actor: ACTOR,
      projects,
      creationScopes: [{ ...DEFAULT_CREATION_SCOPE, excludedProjectTypeIds: [TYPE_EXCLUDED] }],
    });
    expect(facts.activeProjectIds).toEqual(new Set([PROJECT_ID]));
  });
});
