import { StreamableFile } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import {
  Permission,
  type AuthUser,
  type DrilldownQueryBody,
  type ExportReportBody,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { HomeDashboardService } from './home-dashboard.service.js';
import { HomeController } from './home.controller.js';
import type { HomeService } from './home.service.js';

const FILE_1 = '11111111-1111-4111-8111-111111111111';
const ADMIN: AuthUser = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'admin@nodus.local',
  displayName: 'Администратор',
  permissions: [Permission.HOME_MANAGE],
};

describe('HomeController v2 HTTP-эндпоинты (#1466)', () => {
  it('делегирует getBuilderSchema, drillDownWidget, exportXlsx и uploadMedia (multipart)', async () => {
    const buffer = Buffer.from('home-xlsx');
    const dashboard = {
      getBuilderSchema: vi.fn().mockResolvedValue({ entities: [] }),
      drillDownWidget: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      exportHomeXlsx: vi.fn().mockResolvedValue(buffer),
      uploadHomeMedia: vi.fn().mockResolvedValue({
        fileId: FILE_1,
        url: '/u',
        name: 'img.png',
        mime: 'image/png',
        size: 10,
      }),
    };
    const ctrl = new HomeController(
      {} as HomeService,
      dashboard as unknown as HomeDashboardService,
    );

    await ctrl.getBuilderSchema(ADMIN);
    const drillBody: DrilldownQueryBody = {
      query: { kind: 'kpi', source: 'tasks', metric: 'tasks_active', period: '30d' },
      limit: 10,
    };
    await ctrl.drillDownWidget(drillBody, ADMIN);
    expect(dashboard.getBuilderSchema).toHaveBeenCalledWith(ADMIN);
    expect(dashboard.drillDownWidget).toHaveBeenCalledWith(drillBody, ADMIN);

    const headers: Record<string, unknown> = {};
    const reply = {
      header: vi.fn((k: string, v: unknown) => {
        headers[k] = v;
      }),
    } as unknown as FastifyReply;
    const exportBody: ExportReportBody = { period: '30d' };
    expect(await ctrl.exportXlsx(exportBody, ADMIN, reply)).toBeInstanceOf(StreamableFile);
    expect(headers['Content-Disposition']).toBe(
      `attachment; filename="home-dashboard.xlsx"; filename*=UTF-8''${encodeURIComponent('Главная — Nodus.xlsx')}`,
    );
    expect(headers['Content-Length']).toBe(buffer.byteLength);

    const streamOk = { resume: vi.fn() };
    const reqOk = {
      parts: async function* () {
        yield { type: 'field', fieldname: 'size', value: '10' };
        yield { type: 'file', filename: 'logo.png', mimetype: 'image/png', file: streamOk };
      },
    } as unknown as FastifyRequest;
    expect((await ctrl.uploadMedia(ADMIN, reqOk)).fileId).toBe(FILE_1);

    const streamBad = { resume: vi.fn() };
    const reqBad = {
      parts: async function* () {
        yield { type: 'file', filename: 'x.png', mimetype: 'image/png', file: streamBad };
      },
    } as unknown as FastifyRequest;
    await expect(ctrl.uploadMedia(ADMIN, reqBad)).rejects.toBeInstanceOf(DomainException);
    expect(streamBad.resume).toHaveBeenCalledTimes(1);

    dashboard.uploadHomeMedia.mockRejectedValueOnce(new Error('fail'));
    const streamErr = { resume: vi.fn() };
    const reqErr = {
      parts: async function* () {
        yield { type: 'field', fieldname: 'size', value: '5' };
        yield { type: 'file', filename: 'x.png', mimetype: 'image/png', file: streamErr };
      },
    } as unknown as FastifyRequest;
    await expect(ctrl.uploadMedia(ADMIN, reqErr)).rejects.toThrow('fail');
    expect(streamErr.resume).toHaveBeenCalledTimes(1);
  });
});
