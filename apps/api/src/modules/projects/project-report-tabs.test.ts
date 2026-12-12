import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type PinnedCardTab } from '@nodus/contracts';

import type { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { filterVisibleDefaultTabs } from '../../core/lists/card-default-tabs.helper.js';
import type { ReportReader } from '../../core/ports/report-reader.port.js';
import { ProjectTypeTabCleanerProvider } from './ports/project-type-tab-cleaner.provider.js';
import { updateProjectType } from './project-type-form.js';

const REPORT_ID = '00000000-0000-4000-8000-0000000000f1';
const OTHER_REPORT_ID = '00000000-0000-4000-8000-0000000000f2';
const TYPE_ID = '00000000-0000-4000-8000-0000000000t1';

const REPORT_TAB: PinnedCardTab = {
  id: 'tab-rep-1',
  title: 'Сводка проекта',
  source: { kind: 'report', reportId: REPORT_ID, scope: 'project' },
};

const OTHER_REPORT_TAB: PinnedCardTab = {
  id: 'tab-rep-2',
  title: 'Трудозатраты',
  source: { kind: 'report', reportId: OTHER_REPORT_ID, scope: 'project' },
};

/** Тесты интеграции вкладок отчётов (`kind = 'report'`) в типах и карточках проектов (#1466). */
describe('Project report tabs integration (#1466)', () => {
  it('filterVisibleDefaultTabs скрывает вкладку report fail-closed без провайдера и при запрете доступа', async () => {
    const actor = { id: 'u-1', permissions: [] };

    const withoutDeps = await filterVisibleDefaultTabs([REPORT_TAB], 'project', actor, {});
    expect(withoutDeps).toEqual([]);

    const denied = await filterVisibleDefaultTabs(
      [REPORT_TAB, OTHER_REPORT_TAB],
      'project',
      actor,
      {
        canViewReport: async (id) => id === REPORT_ID,
      },
    );
    expect(denied.map((t) => t.id)).toEqual(['tab-rep-1']);
  });

  it('updateProjectType отклоняет несуществующий или непроектный reportId ошибкой 422', async () => {
    const types = {
      lockForms: vi.fn(async () => undefined),
      findById: vi.fn(async () => ({
        id: TYPE_ID,
        name: 'Договор',
        workflowId: 'wf-1',
        form: { sections: [] },
        roles: [],
        scheme: null,
        folderTree: null,
      })),
      nameTaken: vi.fn(async () => false),
      update: vi.fn(),
    };
    const registry = { lockRegistry: vi.fn(async () => undefined) };
    const reports: ReportReader = {
      existsProjectReport: vi.fn(async () => false),
      filterVisibleReportIds: vi.fn(async () => new Set<string>()),
    };

    await expect(
      updateProjectType(
        {
          types: types as never,
          nodeKinds: {} as never,
          registry: registry as never,
          eventBus: { emit: vi.fn() } as never,
          reports,
        },
        {} as TransactionClient,
        TYPE_ID,
        { defaultTabs: [REPORT_TAB] },
        'u-admin',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(types.update).not.toHaveBeenCalled();
  });

  it('ProjectTypeTabCleanerProvider находит привязки и синхронно вычищает удалённый шаблон из default_tabs_json', async () => {
    const prisma = {
      projectType: {
        findMany: vi.fn(async () => [
          { id: TYPE_ID, name: 'ПИР', defaultTabsJson: [REPORT_TAB, OTHER_REPORT_TAB] },
          { id: 't-2', name: 'Пустой', defaultTabsJson: [] },
        ]),
      },
    } as unknown as PrismaService;
    const provider = new ProjectTypeTabCleanerProvider(prisma);

    const usage = await provider.findTypesUsingReport(REPORT_ID);
    expect(usage).toEqual([{ id: TYPE_ID, name: 'ПИР' }]);

    const update = vi.fn(async () => undefined);
    const tx = {
      $queryRaw: vi.fn(async () => [
        { id: TYPE_ID, default_tabs_json: [REPORT_TAB, OTHER_REPORT_TAB] },
        { id: 't-2', default_tabs_json: [] },
      ]),
      projectType: { update },
    } as unknown as TransactionClient;

    const affected = await provider.removeReportFromProjectTypes(REPORT_ID, tx);
    expect(affected).toEqual([TYPE_ID]);
    expect(update).toHaveBeenCalledWith({
      where: { id: TYPE_ID },
      data: { defaultTabsJson: [OTHER_REPORT_TAB] },
    });
  });
});
