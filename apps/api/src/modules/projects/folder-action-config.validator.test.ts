import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { RegistryReader } from '../registries/ports/registry-reader.port.js';
import { assertNodeKindRegistriesAllowed } from './folder-action-config.validator.js';

const REG_ID = '00000000-0000-4000-8000-000000000099';
const TX = {} as TransactionClient;

describe('assertNodeKindRegistriesAllowed (#865)', () => {
  it('без workflow.manage запрещает шаги, records-условия и показатели на закрытый реестр (403)', async () => {
    const registries = {
      existsActive: vi.fn(async () => true),
      canAccessRegistryAction: vi.fn(async () => false),
      canViewRegistry: vi.fn(async () => false),
    } as unknown as RegistryReader;
    const editor = { id: 'u1', permissions: [Permission.PROJECT_SETUP_MANAGE] };
    const actions = [
      {
        id: 'act-1',
        rules: {
          conditions: [
            {
              kind: 'records',
              query: {
                subject: { kind: 'registry_rows', registryId: REG_ID, scope: 'all' },
                where: [],
                quantifier: 'any',
              },
            },
          ],
          validators: [],
          steps: [{ kind: 'add_registry_row', registryId: REG_ID, writes: [], form: false }],
        },
      },
    ];
    await expect(
      assertNodeKindRegistriesAllowed(registries, TX, { actions: actions as never }, editor),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const indicators = [{ id: 'ind-1', source: { kind: 'registry_rows', registryId: REG_ID } }];
    await expect(
      assertNodeKindRegistriesAllowed(registries, TX, { indicators: indicators as never }, editor),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    (registries.canAccessRegistryAction as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        { actions: actions as never, indicators: indicators as never },
        editor,
      ),
    ).resolves.toBeUndefined();
  });

  it('с workflow.manage проверяет активность реестра (422 при архивном/несуществующем)', async () => {
    const registries = {
      existsActive: vi.fn(async () => false),
      canAccessRegistryAction: vi.fn(async () => false),
      canViewRegistry: vi.fn(async () => false),
    } as unknown as RegistryReader;
    const admin = { id: 'u2', permissions: [Permission.WORKFLOW_MANAGE] };
    const indicators = [{ id: 'ind-1', source: { kind: 'registry_rows', registryId: REG_ID } }];
    await expect(
      assertNodeKindRegistriesAllowed(registries, TX, { indicators: indicators as never }, admin),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });
});
