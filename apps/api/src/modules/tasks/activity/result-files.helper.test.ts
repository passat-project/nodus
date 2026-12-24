import { describe, expect, it, vi } from 'vitest';
import {
  extractDirectResultFileIds,
  hydrateTaskResultFiles,
  resolveFilesForResult,
  toSystemResultFiles,
  toTaskResultDto,
} from './result-files.helper.js';

const FILE_IMG = '11111111-1111-4111-8111-111111111111';
const FILE_DOC = '22222222-2222-4222-8222-222222222222';
const ATT_1 = '33333333-3333-4333-8333-333333333333';
const ATT_2 = '44444444-4444-4444-8444-444444444444';

describe('result-files.helper (#1848)', () => {
  it('извлекает fileIds напрямую и поддерживает fallback на attachmentIds при пустых messageIds (миграция Bitrix24)', () => {
    expect(
      extractDirectResultFileIds({
        messageIds: [],
        attachmentIds: [FILE_DOC],
        fileIds: [FILE_IMG, FILE_IMG],
      }),
    ).toEqual([FILE_IMG]);

    expect(
      extractDirectResultFileIds({
        messageIds: [],
        attachmentIds: [FILE_DOC],
        fileIds: [],
      }),
    ).toEqual([FILE_DOC]);

    expect(
      extractDirectResultFileIds({
        messageIds: ['55555555-5555-4555-8555-555555555555'],
        attachmentIds: [FILE_DOC],
        fileIds: [],
      }),
    ).toEqual([]);
  });

  it('батчем гидратирует живые файлы итогов (url + pdfUrl для офиса) и фильтрует удалённые', async () => {
    const attachments = {
      findLiveByTaskAndFileIds: vi.fn(async () => [
        { id: ATT_1, fileId: FILE_IMG, scope: 'result' },
        { id: ATT_2, fileId: FILE_DOC, scope: 'result' },
      ]),
    };
    const fileReader = {
      refs: vi.fn(async () => [
        { id: FILE_IMG, name: 'photo.png', mime: 'image/png', size: 1200, version: 1 },
        {
          id: FILE_DOC,
          name: 'Отчёт.docx',
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: 4096,
          version: 3,
        },
      ]),
    };
    const signedUrls = {
      fileContentUrl: vi.fn((id: string) => `/files/${id}`),
      fileDerivativeUrl: vi.fn((id: string) => `/files/${id}/pdf`),
    };

    const map = await hydrateTaskResultFiles(
      'task-1',
      [{ messageIds: [], attachmentIds: [], fileIds: [FILE_IMG, FILE_DOC] }],
      {
        attachments: attachments as never,
        fileReader: fileReader as never,
        signedUrls: signedUrls as never,
      },
    );

    expect(map.get(FILE_IMG)).toMatchObject({
      id: ATT_1,
      fileId: FILE_IMG,
      previewKind: 'image',
      url: `/files/${FILE_IMG}`,
      pdfUrl: null,
    });
    expect(map.get(FILE_DOC)).toMatchObject({
      id: ATT_2,
      fileId: FILE_DOC,
      previewKind: 'office',
      url: `/files/${FILE_DOC}`,
      pdfUrl: `/files/${FILE_DOC}/pdf`,
    });

    const list = resolveFilesForResult(
      { messageIds: [], attachmentIds: [], fileIds: [FILE_DOC, FILE_IMG] },
      map,
    );
    expect(list.map((f) => f.fileId)).toEqual([FILE_DOC, FILE_IMG]);
    expect(toSystemResultFiles(list)).toEqual([
      { fileId: FILE_DOC, name: 'Отчёт.docx', mime: list[0]!.mime, size: 4096 },
      { fileId: FILE_IMG, name: 'photo.png', mime: 'image/png', size: 1200 },
    ]);

    const dto = toTaskResultDto(
      {
        id: 'r1',
        text: 'Готово',
        messageIds: [],
        attachmentIds: [],
        fileIds: [FILE_IMG],
        authorId: 'u1',
        createdAt: new Date('2026-12-24T14:00:00Z'),
        updatedAt: new Date('2026-12-24T15:00:00Z'),
      },
      { id: 'u1', displayName: 'Иван', avatarUrl: null },
      map,
      { canEdit: false, canCheck: true },
      'u1',
    );
    expect(dto.canEdit).toBe(true);
    expect(dto.canDelete).toBe(true);
    expect(dto.updatedAt).toBe('2026-12-24T15:00:00.000Z');
    expect(dto.files).toHaveLength(1);
  });
});
