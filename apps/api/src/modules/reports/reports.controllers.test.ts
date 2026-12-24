import { StreamableFile } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  defaultHomeDashboardDocument,
  type AuthUser,
  type CreateReportBody,
  type DrilldownQueryBody,
  type ExportReportBody,
  type SaveDashboardBody,
  type UpdateReportBody,
  type UpdateReportSharesBody,
  type WidgetQueryBody,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { ReportFoldersService } from './report-folders.service.js';
import { ReportFoldersController } from './report-folders.controller.js';
import type { ReportsMediaService } from './reports-media.service.js';
import type { ReportsQueryService } from './reports-query.service.js';
import { ReportsQueryController } from './reports-query.controller.js';
import type { ReportsService } from './reports.service.js';
import { ReportsController } from './reports.controller.js';

/** Тестовый пользователь и константный UUID отчёта/папки. */
const ACTOR: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'user@nodus.local',
  displayName: 'Аналитик',
  permissions: [],
};
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/** Создаёт мок `FastifyRequest.parts()` для проверки multipart-загрузки. */
function mockMultipartRequest(parts: unknown[]): FastifyRequest {
  return {
    parts: async function* () {
      for (const part of parts) yield part;
    },
  } as unknown as FastifyRequest;
}

/** Юнит-тесты REST-контроллеров модуля «Отчёты» (#1466): проброс сервисов, multipart и экспорт xlsx. */
describe('Reports controllers (#1466)', () => {
  it('ReportsController пробрасывает CRUD, шары, документ и избранное в ReportsService', async () => {
    const reports = {
      create: vi.fn().mockResolvedValue({ id: ID }),
      updateMeta: vi.fn().mockResolvedValue({ id: ID }),
      delete: vi.fn().mockResolvedValue(undefined),
      saveDocument: vi.fn().mockResolvedValue({ id: ID }),
      getShares: vi.fn().mockResolvedValue({ rules: [] }),
      updateShares: vi.fn().mockResolvedValue({ rules: [] }),
      setFavorite: vi.fn().mockResolvedValue(undefined),
    };
    const media = { uploadMedia: vi.fn() };
    const ctrl = new ReportsController(
      reports as unknown as ReportsService,
      media as unknown as ReportsMediaService,
    );

    const createBody: CreateReportBody = {
      title: 'Отчёт',
      section: 'personal',
      scopeKind: 'company',
      icon: 'chart',
    };
    const updateBody: UpdateReportBody = { title: 'Новый заголовок' };
    const saveDocBody: SaveDashboardBody = {
      expectedRevision: 0,
      document: defaultHomeDashboardDocument(),
    };
    const sharesBody: UpdateReportSharesBody = { rules: [] };

    await ctrl.create(createBody, ACTOR);
    await ctrl.updateMeta(ID, updateBody, ACTOR);
    await ctrl.delete(ID, ACTOR);
    await ctrl.saveDocument(ID, saveDocBody, ACTOR);
    await ctrl.getShares(ID, ACTOR);
    await ctrl.updateShares(ID, sharesBody, ACTOR);
    await ctrl.addFavorite(ID, ACTOR);
    await ctrl.removeFavorite(ID, ACTOR);

    expect(reports.create).toHaveBeenCalledWith(createBody, ACTOR);
    expect(reports.updateMeta).toHaveBeenCalledWith(ID, updateBody, ACTOR);
    expect(reports.delete).toHaveBeenCalledWith(ID, ACTOR);
    expect(reports.saveDocument).toHaveBeenCalledWith(ID, saveDocBody, ACTOR);
    expect(reports.getShares).toHaveBeenCalledWith(ID, ACTOR);
    expect(reports.updateShares).toHaveBeenCalledWith(ID, sharesBody, ACTOR);
    expect(reports.setFavorite).toHaveBeenNthCalledWith(1, ID, true, ACTOR);
    expect(reports.setFavorite).toHaveBeenNthCalledWith(2, ID, false, ACTOR);
  });

  it('ReportsController.uploadMedia парсит multipart-поля и обрабатывает ошибки со сбросом потока', async () => {
    const uploadMedia = vi.fn().mockResolvedValue({
      fileId: ID,
      url: '/files/1',
      name: 'pic.png',
      mime: 'image/png',
      size: 12,
    });
    const ctrl = new ReportsController(
      {} as ReportsService,
      { uploadMedia } as unknown as ReportsMediaService,
    );

    const streamOk = { resume: vi.fn() };
    const res = await ctrl.uploadMedia(
      ID,
      ACTOR,
      mockMultipartRequest([
        { type: 'field', fieldname: 'size', value: '12' },
        { type: 'field', fieldname: 'size', value: '999' }, // дубликат игнорируется
        { type: 'file', filename: '', mimetype: '', file: streamOk },
      ]),
    );
    expect(res.fileId).toBe(ID);
    expect(uploadMedia).toHaveBeenCalledWith(
      ID,
      ACTOR,
      { name: 'image.png', mime: 'application/octet-stream', size: 12 },
      streamOk,
    );

    // Отсутствует file-часть -> VALIDATION_FAILED.
    await expect(
      ctrl.uploadMedia(
        ID,
        ACTOR,
        mockMultipartRequest([{ type: 'field', fieldname: 'size', value: '5' }]),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    // Отрицательный/нечисловой size -> drain потока + VALIDATION_FAILED.
    const streamBadSize = { resume: vi.fn() };
    await expect(
      ctrl.uploadMedia(
        ID,
        ACTOR,
        mockMultipartRequest([
          { type: 'field', fieldname: 'size', value: '-1' },
          { type: 'file', filename: 'a.png', mimetype: 'image/png', file: streamBadSize },
        ]),
      ),
    ).rejects.toBeInstanceOf(DomainException);
    expect(streamBadSize.resume).toHaveBeenCalledTimes(1);

    // Ошибка из сервиса -> drain потока и проброс ошибки.
    const streamErr = { resume: vi.fn() };
    uploadMedia.mockRejectedValueOnce(new Error('storage down'));
    await expect(
      ctrl.uploadMedia(
        ID,
        ACTOR,
        mockMultipartRequest([
          { type: 'field', fieldname: 'size', value: '10' },
          { type: 'file', filename: 'a.png', mimetype: 'image/png', file: streamErr },
        ]),
      ),
    ).rejects.toThrow('storage down');
    expect(streamErr.resume).toHaveBeenCalledTimes(1);
  });

  it('ReportsQueryController делегирует чтения/BI-запросы и выставляет заголовки при exportXlsx', async () => {
    const buffer = Buffer.from('xlsx-binary');
    const queries = {
      getTree: vi.fn().mockResolvedValue({ folders: [], reports: [] }),
      getBuilderSchema: vi.fn().mockResolvedValue({ entities: [] }),
      list: vi.fn().mockResolvedValue({ items: [] }),
      getDetail: vi.fn().mockResolvedValue({ id: ID }),
      getUsage: vi.fn().mockResolvedValue({ projectTypes: [] }),
      queryWidget: vi.fn().mockResolvedValue({ status: 'ok', generatedAt: '', data: null }),
      drillDownWidget: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      exportXlsx: vi.fn().mockResolvedValue({ payload: buffer, title: 'Сводка проекта' }),
    };
    const ctrl = new ReportsQueryController(queries as unknown as ReportsQueryService);

    await ctrl.getTree({ section: 'shared' }, ACTOR);
    await ctrl.getBuilderSchema(ACTOR);
    await ctrl.list({ section: 'personal', scopeKind: 'company' }, ACTOR);
    await ctrl.getDetail(ID, ACTOR);
    await ctrl.getUsage(ID, ACTOR);

    const wBody: WidgetQueryBody = {
      kind: 'kpi',
      source: 'tasks',
      metric: 'tasks_active',
      period: '30d',
    };
    await ctrl.queryWidget(ID, wBody, ACTOR);

    const dBody: DrilldownQueryBody = { query: wBody, limit: 20 };
    await ctrl.drillDownWidget(ID, dBody, ACTOR);

    const headers: Record<string, unknown> = {};
    const reply = {
      header: vi.fn((k: string, v: unknown) => {
        headers[k] = v;
      }),
    } as unknown as FastifyReply;
    const exportBody: ExportReportBody = { period: '30d' };
    const streamable = await ctrl.exportXlsx(ID, exportBody, ACTOR, reply);

    expect(streamable).toBeInstanceOf(StreamableFile);
    expect(queries.exportXlsx).toHaveBeenCalledWith(ID, exportBody, ACTOR);
    expect(headers['Content-Type']).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(headers['Content-Disposition']).toBe(
      `attachment; filename="report.xlsx"; filename*=UTF-8''${encodeURIComponent('Сводка проекта.xlsx')}`,
    );
    expect(headers['Content-Length']).toBe(buffer.byteLength);
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Cache-Control']).toBe('no-store');

    // При пустом заголовке используется имя по умолчанию «Отчёт.xlsx».
    queries.exportXlsx.mockResolvedValueOnce({ payload: buffer, title: '' });
    await ctrl.exportXlsx(ID, exportBody, ACTOR, reply);
    expect(headers['Content-Disposition']).toContain(encodeURIComponent('Отчёт.xlsx'));
  });

  it('ReportFoldersController пробрасывает create/update/delete в ReportFoldersService', async () => {
    const folders = {
      create: vi.fn().mockResolvedValue({ id: ID }),
      update: vi.fn().mockResolvedValue({ id: ID }),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    const ctrl = new ReportFoldersController(folders as unknown as ReportFoldersService);

    await ctrl.createFolder({ section: 'shared', name: 'Проекты' }, ACTOR);
    await ctrl.updateFolder(ID, { name: 'Архив' }, ACTOR);
    await ctrl.deleteFolder(ID, ACTOR);

    expect(folders.create).toHaveBeenCalledWith({ section: 'shared', name: 'Проекты' }, ACTOR);
    expect(folders.update).toHaveBeenCalledWith(ID, { name: 'Архив' }, ACTOR);
    expect(folders.delete).toHaveBeenCalledWith(ID, ACTOR);
  });
});
