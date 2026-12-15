import {
  ErrorCode,
  TASK_ATTACHMENT_LIMITS,
  formatSystemBlockText,
  isFinalState,
  type ChatMessage,
  type SystemBlock,
  type SystemFileRef,
  type TaskAttachment,
  type TaskAttachmentPreviewKind,
} from '@nodus/contracts';
import { http, HttpResponse } from 'msw';

import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import {
  demoSubtasks,
  demoTaskAttachments,
  demoTaskMessages,
  demoTasks,
  taskDetailOf,
} from '../../../../shared/mocks/data/tasks.js';
import { userRef } from '../../../../shared/mocks/data/users.js';

/** Классификация маршрута просмотрщика для мок-вложений (зеркало серверной логики). */
function mockPreviewKind(mime: string, name: string): TaskAttachmentPreviewKind {
  const lower = name.toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime === 'application/pdf' || lower.endsWith('.pdf')) return 'pdf';
  if (
    lower.endsWith('.docx') ||
    lower.endsWith('.xlsx') ||
    lower.endsWith('.pptx') ||
    lower.endsWith('.doc') ||
    lower.endsWith('.xls') ||
    lower.endsWith('.ppt') ||
    lower.endsWith('.odt') ||
    lower.endsWith('.ods')
  ) {
    return 'office';
  }
  return 'file';
}

/** Находит задачу в основном списке или среди свежесозданных подзадач. */
function findDemoTask(id: string) {
  return (
    demoTasks.find((task) => task.id === id) ??
    Object.values(demoSubtasks)
      .flat()
      .find((task) => task.id === id)
  );
}

/** Пишет или дописывает тихую системную строку в мок-ленте чата задачи по `batchId`. */
function pushMockTaskFilesSystemMessage(
  taskId: string,
  action: 'added' | 'removed',
  fileRef: SystemFileRef,
  batchId: string | null,
): void {
  const actor = getMockActor();
  const clientMessageId =
    action === 'added' && batchId
      ? `sys:task-files:${taskId}:${batchId}`
      : `sys:${crypto.randomUUID()}`;
  const existing =
    action === 'added' && batchId
      ? demoTaskMessages.find(
          (msg) =>
            msg.conversationId === taskId &&
            msg.kind === 'system' &&
            msg.clientMessageId === clientMessageId,
        )
      : undefined;

  if (existing && existing.block?.kind === 'system') {
    const prevFiles = existing.block.files ?? [];
    if (prevFiles.some((item) => item.fileId === fileRef.fileId)) return;
    const nextBlock: SystemBlock = {
      ...existing.block,
      files: [...prevFiles, fileRef],
    };
    existing.block = nextBlock;
    existing.text = formatSystemBlockText(nextBlock);
    return;
  }

  const block: SystemBlock = {
    kind: 'system',
    event: 'task_files_changed',
    entity: 'task',
    action,
    files: [fileRef],
  };
  const nextSeq =
    demoTaskMessages
      .filter((msg) => msg.conversationId === taskId)
      .reduce((max, msg) => Math.max(max, msg.seq), 0) + 1;

  const message: ChatMessage = {
    id: crypto.randomUUID(),
    conversationId: taskId,
    seq: nextSeq,
    clientMessageId,
    author: userRef(actor.id),
    text: formatSystemBlockText(block),
    kind: 'system',
    block,
    replyToId: null,
    reply: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    readAt: null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt: new Date().toISOString(),
  };
  demoTaskMessages.push(message);
}

/**
 * MSW-хендлеры вложений карточки задачи (#495):
 * проверяют 404, 409 (`TASK_CLOSED_ATTACHMENTS`, `TASK_ATTACHMENT_LIMIT`),
 * 413 (`TASK_ATTACHMENT_TOO_LARGE`), 403 (`canUploadAttachments`/`canDelete`),
 * обновляют `demoTaskAttachments` и пишут тихую строку в `demoTaskMessages`.
 */
export const tasksAttachmentsHandlers = [
  http.post('*/api/v1/tasks/:id/attachments', async ({ params, request }) => {
    const taskId = String(params.id);
    const task = findDemoTask(taskId);
    if (!task) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Task not found' },
        { status: 404 },
      );
    }
    const detail = taskDetailOf(task);
    if (isFinalState(task.stage.systemState)) {
      return HttpResponse.json(
        { code: ErrorCode.TASK_CLOSED_ATTACHMENTS, message: 'Task is closed' },
        { status: 409 },
      );
    }
    if (!detail.access.canUploadAttachments) {
      return HttpResponse.json(
        { code: ErrorCode.FORBIDDEN, message: 'Forbidden' },
        { status: 403 },
      );
    }
    const current = demoTaskAttachments[taskId] ?? [];
    if (current.length >= TASK_ATTACHMENT_LIMITS.maxFiles) {
      return HttpResponse.json(
        { code: ErrorCode.TASK_ATTACHMENT_LIMIT, message: 'Attachment limit reached' },
        { status: 409 },
      );
    }
    const formData = await request.formData();
    const files = formData
      .getAll('file')
      .filter(
        (entry): entry is File =>
          typeof entry === 'object' && entry !== null && 'size' in entry && 'name' in entry,
      );
    if (files.length !== 1) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Expected single file' },
        { status: 400 },
      );
    }
    const file = files[0]!;
    if (file.size > TASK_ATTACHMENT_LIMITS.maxFileBytes) {
      return HttpResponse.json(
        { code: ErrorCode.TASK_ATTACHMENT_TOO_LARGE, message: 'File too large' },
        { status: 413 },
      );
    }
    const sourceRaw = formData.get('source');
    const source = sourceRaw === 'create' ? 'create' : 'card';
    const batchIdRaw = formData.get('batchId');
    const batchId = typeof batchIdRaw === 'string' && batchIdRaw.length > 0 ? batchIdRaw : null;

    const actor = getMockActor();
    const fileId = crypto.randomUUID();
    const attachment: TaskAttachment = {
      id: crypto.randomUUID(),
      fileId,
      name: file.name || 'file',
      mime: file.type || 'application/octet-stream',
      size: file.size,
      previewKind: mockPreviewKind(file.type || 'application/octet-stream', file.name || 'file'),
      url: `/api/v1/files/${fileId}/content`,
      pdfUrl: null,
      uploadedBy: userRef(actor.id),
      canDelete: true,
      createdAt: new Date().toISOString(),
    };
    demoTaskAttachments[taskId] = [...current, attachment];

    if (source !== 'create') {
      pushMockTaskFilesSystemMessage(
        taskId,
        'added',
        {
          fileId: attachment.fileId,
          name: attachment.name,
          mime: attachment.mime,
          size: attachment.size,
          url: attachment.url,
          pdfUrl: attachment.pdfUrl,
        },
        batchId,
      );
    }

    return HttpResponse.json(attachment, { status: 201 });
  }),

  http.delete('*/api/v1/tasks/:id/attachments/:attachmentId', ({ params }) => {
    const taskId = String(params.id);
    const attachmentId = String(params.attachmentId);
    const task = findDemoTask(taskId);
    if (!task) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Task not found' },
        { status: 404 },
      );
    }
    if (isFinalState(task.stage.systemState)) {
      return HttpResponse.json(
        { code: ErrorCode.TASK_CLOSED_ATTACHMENTS, message: 'Task is closed' },
        { status: 409 },
      );
    }
    const current = demoTaskAttachments[taskId] ?? [];
    const target = current.find((item) => item.id === attachmentId);
    if (!target) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Attachment not found' },
        { status: 404 },
      );
    }
    if (!target.canDelete) {
      return HttpResponse.json(
        { code: ErrorCode.FORBIDDEN, message: 'Forbidden' },
        { status: 403 },
      );
    }
    demoTaskAttachments[taskId] = current.filter((item) => item.id !== attachmentId);

    // Зануляем URL удалённого файла во всех системных строках чата.
    for (const msg of demoTaskMessages) {
      if (msg.conversationId === taskId && msg.block?.kind === 'system' && msg.block.files) {
        msg.block = {
          ...msg.block,
          files: msg.block.files.map((item) =>
            item.fileId === target.fileId ? { ...item, url: null, pdfUrl: null } : item,
          ),
        };
      }
    }
    pushMockTaskFilesSystemMessage(
      taskId,
      'removed',
      {
        fileId: target.fileId,
        name: target.name,
        mime: target.mime,
        size: target.size,
        url: null,
        pdfUrl: null,
      },
      null,
    );

    return new HttpResponse(null, { status: 204 });
  }),
];
