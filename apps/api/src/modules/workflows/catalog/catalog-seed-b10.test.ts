import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { customFieldKey, type CreationForm } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { NodeKindCatalogSeeder } from '../../projects/ports/node-kind-catalog-seeder.port.js';
import { CatalogBootstrap } from './catalog.bootstrap.js';
import { createCatalogRefs } from './catalog-refs.js';
import {
  resolveTypeCreationForm,
  seedCatalogNodeKinds,
  seedTypeFieldBindings,
} from './catalog-seed.js';

const F1 = '55700000-0000-4000-8000-000000000001';
const F2 = '55700000-0000-4000-8000-000000000002';
const F_MISSING = '55700000-0000-4000-8000-000000000099';
const TX = {} as TransactionClient;

describe('catalog-seed: расширенные хелперы Б10 (#557)', () => {
  const fieldNumbers = new Map<string, number>([
    [F1, 101],
    [F2, 102],
  ]);
  const refs = createCatalogRefs({
    workflowCode: 'task.chg',
    stages: new Map(),
    transitions: new Map(),
    templates: new Map(),
    types: new Map([['chg', '99990000-0000-4000-8000-000000000001']]),
    fieldNumbers,
    foreignTransition: async () => null,
  });

  it('resolveTypeCreationForm отбрасывает слоты отсутствующих атрибутов и резолвит @field_number', async () => {
    expect(await resolveTypeCreationForm(undefined, refs, fieldNumbers)).toBeUndefined();

    const form: CreationForm = {
      hideTitle: true,
      titleFormula: {
        kind: 'field',
        source: { kind: 'self' },
        number: `@field_number:${F2}` as unknown as number,
      },
      fields: [
        { key: 'description', label: null, required: false, preset: null },
        { key: customFieldKey(F1), label: null, required: false, preset: null },
        { key: customFieldKey(F_MISSING), label: null, required: false, preset: null },
      ],
      chips: [],
    };
    const resolved = await resolveTypeCreationForm(form, refs, fieldNumbers);
    expect(resolved?.fields).toHaveLength(2);
    expect(resolved?.titleFormula).toMatchObject({ number: 102 });

    // Битый плейсхолдер в titleFormula → мягкий фолбэк в null.
    const broken = await resolveTypeCreationForm(
      {
        ...form,
        titleFormula: {
          kind: 'field',
          source: { kind: 'self' },
          number: `@field_number:${F_MISSING}` as unknown as number,
        },
      },
      refs,
      fieldNumbers,
    );
    expect(broken?.titleFormula).toBeNull();
  });

  it('seedTypeFieldBindings пропускает отсутствующие атрибуты и резолвит формулы привязки', async () => {
    const ensureBindingConfigs = vi.fn(async () => undefined);
    const customFields = { ensureBindingConfigs } as unknown as CustomFieldRegistry;

    await seedTypeFieldBindings(
      TX,
      customFields,
      'pt-1',
      [
        { fieldId: F_MISSING, numberOnCreate: true },
        { fieldId: F1, numberOnCreate: true },
        {
          fieldId: F2,
          defaultFormula: {
            kind: 'field',
            source: { kind: 'self' },
            number: `@field_number:${F1}` as unknown as number,
          },
          requiresFields: [F1],
        },
      ],
      refs,
      fieldNumbers,
    );

    expect(ensureBindingConfigs).toHaveBeenCalledWith(
      { kind: 'process_type', id: 'pt-1' },
      [
        { fieldId: F1, numberOnCreate: true },
        { fieldId: F2, defaultFormula: { kind: 'field', source: { kind: 'self' }, number: 101 } },
      ],
      TX,
    );
  });

  it('seedCatalogNodeKinds резолвит плейсхолдеры и передаёт валидированный конфиг в порт', async () => {
    const seedCatalogKind = vi.fn(async () => true);
    const seeder = { seedCatalogKind } as unknown as NodeKindCatalogSeeder;

    await seedCatalogNodeKinds(
      TX,
      seeder,
      [
        {
          code: 'kit',
          revision: 2,
          titleFormula: '{name}',
          indicators: [],
          actions: [],
        },
      ],
      refs,
    );

    expect(seedCatalogKind).toHaveBeenCalledWith(TX, {
      code: 'kit',
      revision: 2,
      titleFormula: '{name}',
      indicators: [],
      actions: [],
    });
  });

  it('CatalogBootstrap не вызывает ensureBindingConfigs для настроенного владельцем маршрута (ADR-0021)', async () => {
    const ensureBindingConfigs = vi.fn(async () => undefined);
    const repo = {
      ensureDefaultScheme: vi.fn(async () => ({ id: 'sch-1' })),
      ensureSeries: vi.fn(async (_tx: unknown, d: { code: string }) => ({ id: `ser-${d.code}` })),
      ensureType: vi.fn(async () => ({ id: randomUUID() })),
      ensureTemplate: vi.fn(async () => ({ id: randomUUID() })),
      ensureWorkflow: vi.fn(async () => ({ id: randomUUID() })),
      ensureSchemeEntry: vi.fn(async () => undefined),
      lockWorkflow: vi.fn(async () => undefined),
      seedState: vi.fn(async () => ({ customizedAt: new Date(), catalogRevision: 0 })),
      isTypeCustomized: vi.fn(async () => false),
    };
    const bootstrap = new CatalogBootstrap(
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(TX)) } as never,
      repo as never,
      { emit: vi.fn(async () => undefined) } as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
      { kindIdByName: vi.fn(async () => null) } as never,
      {
        definitions: vi.fn(async () => []),
        ensureBindingConfigs,
      } as never,
      { seedCatalogKind: vi.fn(async () => false) } as never,
    );

    await bootstrap.onApplicationBootstrap();
    expect(ensureBindingConfigs).not.toHaveBeenCalled();
  });
});
