import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser, type DashboardDocumentV2 } from '@nodus/contracts';

import { DashboardExportXlsxService } from './dashboard-export-xlsx.service.js';
import type { DashboardQueryEngineService } from './dashboard-query-engine.service.js';

const ACTOR: AuthUser = {
  id: '00000000-0000-4000-8000-000000000777',
  email: 'u@nodus.local',
  displayName: 'Пользователь',
  permissions: [],
};

const DOC: DashboardDocumentV2 = {
  schemaVersion: 2,
  layoutSettings: { widthMode: 'standard' },
  defaults: { period: '30d' },
  globalFilters: [],
  pages: [
    {
      id: 'p1',
      title: 'Страница',
      widgets: [
        {
          id: 'w1',
          kind: 'kpi',
          title: 'Задачи',
          source: 'tasks',
          metric: 'tasks_active',
          period: '30d',
          tone: 'chart-1',
          icon: 'tasks',
          layout: { x: 0, y: 0, w: 3, h: 2 },
        },
      ],
    },
  ],
};

/** Проверяет лимиты конкурентности, rate-limit и потоковую сборку `.xlsx`. */
describe('DashboardExportXlsxService: потоковая выгрузка и защита от перегрузки', () => {
  it('buildWorkbookStream отдаёт Readable-поток ZIP (.xlsx) и освобождает слот после завершения', async () => {
    const engine = {
      queryWidget: vi.fn().mockResolvedValue({
        status: 'ok',
        generatedAt: '2026-12-24T00:00:00Z',
        data: { kind: 'kpi', value: 12, previousValue: 10, deltaPercent: 20 },
      }),
    } as unknown as DashboardQueryEngineService;
    const svc = new DashboardExportXlsxService(engine);

    const stream = await svc.buildWorkbookStream({
      title: 'Отчёт',
      document: DOC,
      actor: ACTOR,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const buf = Buffer.concat(chunks);
    // ZIP-архив OOXML начинается с сигнатуры PK (0x50 0x4B).
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
  });

  it('отклоняет 4-ю одновременную выгрузку и превышение per-user rate-limit с 429 RATE_LIMITED', async () => {
    let releaseQuery!: () => void;
    const gate = new Promise<void>((r) => {
      releaseQuery = r;
    });
    const engine = {
      queryWidget: vi.fn(async () => {
        await gate;
        return {
          status: 'ok' as const,
          generatedAt: '2026-12-24T00:00:00Z',
          data: { kind: 'kpi' as const, value: 1, previousValue: null, deltaPercent: null },
        };
      }),
    } as unknown as DashboardQueryEngineService;
    const svc = new DashboardExportXlsxService(engine);

    const makeActor = (n: number): AuthUser => ({
      ...ACTOR,
      id: `00000000-0000-4000-8000-00000000000${n}`,
    });

    const p1 = svc.buildWorkbook({ title: 'A', document: DOC, actor: makeActor(1) });
    // Один сотрудник не может занять 2 слота одновременно (per-user concurrency = 1).
    await expect(
      svc.buildWorkbook({ title: 'A-dup', document: DOC, actor: makeActor(1) }),
    ).rejects.toMatchObject({ code: ErrorCode.RATE_LIMITED, httpStatus: 429 });
    const p2 = svc.buildWorkbook({ title: 'B', document: DOC, actor: makeActor(2) });
    const p3 = svc.buildWorkbook({ title: 'C', document: DOC, actor: makeActor(3) });
    await expect(
      svc.buildWorkbook({ title: 'D', document: DOC, actor: makeActor(4) }),
    ).rejects.toMatchObject({ code: ErrorCode.RATE_LIMITED, httpStatus: 429 });

    releaseQuery();
    await Promise.all([p1, p2, p3]);
    // Отклонённый 429 по семафору не сжёг минутную квоту 4-го пользователя.
    await expect(
      svc.buildWorkbook({ title: 'D-retry', document: DOC, actor: makeActor(4) }),
    ).resolves.toBeInstanceOf(Buffer);

    // После освобождения слотов проверяем per-user rate-limit (8 запросов/мин).
    const fastEngine = {
      queryWidget: vi.fn().mockResolvedValue({
        status: 'ok',
        generatedAt: '2026-12-24T00:00:00Z',
        data: { kind: 'kpi', value: 1, previousValue: null, deltaPercent: null },
      }),
    } as unknown as DashboardQueryEngineService;
    const rateSvc = new DashboardExportXlsxService(fastEngine);
    for (let i = 0; i < 8; i += 1) {
      await rateSvc.buildWorkbook({ title: `R${i}`, document: DOC, actor: ACTOR });
    }
    await expect(
      rateSvc.buildWorkbook({ title: 'R9', document: DOC, actor: ACTOR }),
    ).rejects.toMatchObject({ code: ErrorCode.RATE_LIMITED, httpStatus: 429 });
  });
});
