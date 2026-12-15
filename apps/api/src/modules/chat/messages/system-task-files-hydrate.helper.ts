import {
  attachmentPreviewKind,
  isPdfDerivativeCandidate,
  type ChatMessageBlock,
} from '@nodus/contracts';

import {
  DOCUMENT_URL_TTL_SECONDS,
  type SignedUrlService,
} from '../../../core/crypto/signed-url.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FileObjectReader } from '../../../core/ports/file-object-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { MessageRow } from './message-row.js';

/** Собирает типы бесед для гидратации `task_files_changed` (1 батч-запрос только при необходимости, #495 Р4). */
export async function resolveTaskFilesConversationTypes(
  rows: readonly MessageRow[],
  blocks: readonly (ChatMessageBlock | null)[],
  ctx: {
    conversationType?: string;
    conversationTypesById?: ReadonlyMap<string, string>;
  },
  findByIds?: (ids: string[]) => Promise<Map<string, string>>,
): Promise<Map<string, string>> {
  const types = new Map<string, string>(ctx.conversationTypesById ?? []);
  const missing = new Set<string>();
  for (let i = 0; i < rows.length; i += 1) {
    const block = blocks[i];
    if (
      block?.kind === 'system' &&
      block.event === 'task_files_changed' &&
      block.action === 'added'
    ) {
      const cid = rows[i]!.conversationId;
      if (ctx.conversationType) types.set(cid, ctx.conversationType);
      else if (!types.has(cid)) missing.add(cid);
    }
  }
  if (missing.size > 0 && findByIds) {
    const loaded = await findByIds([...missing]);
    for (const [cid, type] of loaded) types.set(cid, type);
  }
  return types;
}

/**
 * Единая батч-гидратация ссылок файлов задачи в системных строках
 * `task_files_changed` (`action === 'added'`) для бесед `type === 'task'` (#495, Р4).
 * Вызывается и в `MessageDtoMapper.toDtos`, и в `MessageDtoMapper.toFreshDto`
 * (чтобы 1-й файл, прилетевший по WS, уже имел живой подписанный URL).
 * Живым файлам выдаёт свежий `url` (TTL 30 мин) и `pdfUrl`, удалённым — `null`.
 */
export async function hydrateSystemTaskFiles(
  rows: readonly MessageRow[],
  blocks: readonly (ChatMessageBlock | null)[],
  conversationTypes: ReadonlyMap<string, string>,
  fileReader: FileObjectReader | undefined,
  signedUrls: SignedUrlService,
  opts?: {
    tx?: TransactionClient;
    taskChat?: TaskChatReader;
  },
): Promise<(ChatMessageBlock | null)[]> {
  if (!fileReader) return [...blocks];

  const fileIds = new Set<string>();
  const targetIndices: number[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const block = blocks[i];
    if (
      row.deletedAt === null &&
      conversationTypes.get(row.conversationId) === 'task' &&
      block?.kind === 'system' &&
      block.event === 'task_files_changed' &&
      block.action === 'added' &&
      block.files &&
      block.files.length > 0
    ) {
      targetIndices.push(i);
      for (const file of block.files) {
        fileIds.add(file.fileId);
      }
    }
  }

  if (targetIndices.length === 0 || fileIds.size === 0) return [...blocks];

  const uniqueFileIds = [...fileIds];
  const refs = await fileReader.refs(uniqueFileIds, opts?.tx);
  const liveAttachedIds = opts?.taskChat?.liveAttachmentFileIds
    ? await opts.taskChat.liveAttachmentFileIds(uniqueFileIds, opts.tx)
    : null;
  const refById = new Map(refs.map((ref) => [ref.id, ref]));
  const result = [...blocks];

  for (const idx of targetIndices) {
    const block = blocks[idx];
    if (!block || block.kind !== 'system' || !block.files) continue;
    result[idx] = {
      ...block,
      files: block.files.map((file) => {
        const ref = refById.get(file.fileId);
        const stillAttached = liveAttachedIds ? liveAttachedIds.has(file.fileId) : true;
        if (!ref || !stillAttached) {
          return { ...file, url: null, pdfUrl: null };
        }
        const mime = ref.mime || file.mime || 'application/octet-stream';
        const previewKind = attachmentPreviewKind(file.name, mime);
        return {
          ...file,
          mime,
          size: ref.size,
          url: signedUrls.fileContentUrl(file.fileId, {
            ...(ref.version !== undefined ? { version: ref.version } : {}),
            ttlSeconds: DOCUMENT_URL_TTL_SECONDS,
          }),
          pdfUrl:
            previewKind === 'office' && isPdfDerivativeCandidate(file.name)
              ? signedUrls.fileDerivativeUrl(file.fileId, 'pdf')
              : null,
        };
      }),
    };
  }

  return result;
}

/**
 * Удобная обёртка для `MessageDtoMapper`: резолвит типы бесед (если нужно) и гидрирует
 * системные строки `task_files_changed` одним вызовом.
 */
export async function resolveAndHydrateSystemTaskFiles(
  rows: readonly MessageRow[],
  blocks: readonly (ChatMessageBlock | null)[],
  ctx: {
    conversationType?: string;
    conversationTypesById?: ReadonlyMap<string, string>;
    tx?: TransactionClient;
  },
  deps: {
    findConversationTypesByIds?: (ids: string[]) => Promise<Map<string, string>>;
    fileReader?: FileObjectReader;
    signedUrls: SignedUrlService;
    taskChat?: TaskChatReader;
  },
): Promise<(ChatMessageBlock | null)[]> {
  const convTypes = await resolveTaskFilesConversationTypes(
    rows,
    blocks,
    ctx,
    deps.findConversationTypesByIds,
  );
  return hydrateSystemTaskFiles(rows, blocks, convTypes, deps.fileReader, deps.signedUrls, {
    tx: ctx.tx,
    taskChat: deps.taskChat,
  });
}
