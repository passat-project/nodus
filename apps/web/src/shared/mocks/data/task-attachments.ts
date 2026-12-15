import type { TaskAttachment } from '@nodus/contracts';

import { isoAgo } from './dates.js';
import { tid } from './task-items.js';
import { userIds, userRef } from './users.js';

/** Демо-вложения карточек задач для мок-режима (#495): фото, Word и PDF на задаче №2. */
export const demoTaskAttachments: Record<string, TaskAttachment[]> = {
  [tid(2)]: [
    {
      id: '71000000-0000-4000-8000-000000000001',
      fileId: '72000000-0000-4000-8000-000000000001',
      name: 'Фасад-корпус-Б.png',
      mime: 'image/png',
      size: 482_120,
      previewKind: 'image',
      url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect width="100%25" height="100%25" fill="%234B57C8"/><text x="50%25" y="54%25" dominant-baseline="middle" text-anchor="middle" fill="%23ffffff" font-family="sans-serif" font-size="18">PNG</text></svg>',
      pdfUrl: null,
      uploadedBy: userRef(userIds.klevantovich),
      canDelete: true,
      createdAt: isoAgo(8),
    },
    {
      id: '71000000-0000-4000-8000-000000000002',
      fileId: '72000000-0000-4000-8000-000000000002',
      name: 'Пояснительная-записка-КЖ.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 142_800,
      previewKind: 'office',
      url: '/api/v1/files/72000000-0000-4000-8000-000000000002/content',
      pdfUrl: null,
      uploadedBy: userRef(userIds.klevantovich),
      canDelete: true,
      createdAt: isoAgo(7),
    },
    {
      id: '71000000-0000-4000-8000-000000000003',
      fileId: '72000000-0000-4000-8000-000000000003',
      name: 'Схема-отметок-0-6.pdf',
      mime: 'application/pdf',
      size: 1_240_500,
      previewKind: 'pdf',
      url: '/api/v1/files/72000000-0000-4000-8000-000000000003/content',
      pdfUrl: null,
      uploadedBy: userRef(userIds.klevantovich),
      canDelete: true,
      createdAt: isoAgo(6),
    },
  ],
};
