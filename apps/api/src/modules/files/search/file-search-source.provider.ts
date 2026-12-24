import { Inject, Injectable, Optional } from '@nestjs/common';
import { detectOcrFileKind, fileExtension } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import {
  FILE_TEXT_READER,
  type FileTextReader,
} from '../../../core/ports/file-text-reader.port.js';
import type {
  SearchScanCursor,
  SearchScanPage,
  SearchSourceDocument,
  SearchSourceProvider,
} from '../../../core/ports/search-source.port.js';

const fileSelect = {
  id: true,
  key: true,
  ownerId: true,
  version: true,
  name: true,
  mime: true,
  size: true,
  scanStatus: true,
  derivedFrom: true,
  createdAt: true,
  deletedAt: true,
  versions: { select: { createdAt: true }, orderBy: { version: 'desc' }, take: 1 },
} as const;

/** Системные префиксы ключей S3, не являющиеся пользовательскими файлами в поиске (#1833). */
const SYSTEM_KEY_PREFIXES = ['avatars/', 'stickers/', 'exports/', 'link-previews/'] as const;

/** Потолок знаков выдержки извлечённого текста файла в `search_documents.body`. */
const FILE_EXCERPT_CHARS = 3_000;

/**
 * Разбирает имя файла на поисковые токены + расширение для `keywords` (вес C, #1833):
 * `Акт_КС-2_март_2026.pdf` → `Акт КС 2 март 2026 pdf`,
 * `SmetaReport2026.xlsx` → `Smeta Report 2026 xlsx`.
 * Позволяет находить файлы по любому слову внутри имени с подчёркиваниями, дефисами и точками.
 */
export function buildFileNameKeywords(name: string): string {
  const ext = fileExtension(name);
  const dotIdx = name.lastIndexOf('.');
  const baseName = dotIdx > 0 ? name.slice(0, dotIdx) : name;
  // Разделяем camelCase (`SmetaReport` → `Smeta Report`) и границы букв/цифр (`КС2` → `КС 2`).
  const spaced = baseName
    .replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2')
    .replace(/([\p{L}])(\d)/gu, '$1 $2')
    .replace(/(\d)([\p{L}])/gu, '$1 $2');
  const tokens = spaced
    .split(/[^\p{L}\p{N}]+/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (ext && !tokens.some((token) => token.toLowerCase() === ext)) {
    tokens.push(ext);
  }
  return [...new Set(tokens)].join(' ');
}

/** Проверяет, является ли ключ системным служебным объектом (аватар, стикер, экспорт). */
function isSystemFileKey(key: string): boolean {
  return SYSTEM_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Провайдер источника «файл» (`source_type = 'file'`, #1833):
 * индексирует живые незаражённые корневые объекты `file_objects` (не производные и не системные)
 * по имени файла, нормализованным токенам имени, расширению и извлечённому тексту из `file_text_pages`.
 *
 * Безопасность (ADR-0050, I8):
 * - видимость строки определяется в `SearchVisibilityService` строго через SQL pre-filter по таблице
 *   связей `search_document_files` и видимым родительским сущностям (`task`/`letter`/`message`/`kb_page`):
 *   сироты, удалённые контексты и чужие файлы никогда не попадают в выдачу и фасеты;
 * - файлы с вето `FileAccessRegistry.filterTextDenied` (конфиденциальные письма/задачи, секретные
 *   проекты, закрытые БЗ — fail-closed) получают `confidential: true, aiExcluded: true`, пустой `body`
 *   и `attachmentFileIds: []` — их текст не попадает в `mode=semantic` и `search_chunks`.
 */
@Injectable()
export class FileSearchSourceProvider implements SearchSourceProvider {
  static readonly searchSourceType = 'file' as const;
  readonly searchSourceType = FileSearchSourceProvider.searchSourceType;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly fileAccess?: FileAccessRegistry,
    @Optional() @Inject(FILE_TEXT_READER) private readonly fileTexts?: FileTextReader,
  ) {}

  /** Переиндексация самого файла после завершения OCR или очистки кэша текста (#1833). */
  async loadByFile(fileId: string): Promise<SearchSourceDocument[]> {
    return this.load([fileId]);
  }

  async load(ids: string[]): Promise<SearchSourceDocument[]> {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return [];
    const rows = await this.prisma.fileObject.findMany({
      where: { id: { in: uniqueIds } },
      select: fileSelect,
    });
    const docs = await this.toDocuments(rows);
    const foundIds = new Set(rows.map((row) => row.id));
    for (const id of uniqueIds) {
      if (!foundIds.has(id)) {
        docs.push({ type: 'file', id, deleted: true, sourceUpdatedAt: new Date() });
      }
    }
    return docs;
  }

  async scan(after: SearchScanCursor | null, limit: number): Promise<SearchScanPage> {
    // Keyset-обход по первичному ключу `id` (линейное O(N) по PK-индексу на 200K+ файлах, #1833).
    const rows = await this.prisma.fileObject.findMany({
      where: {
        derivedFrom: null,
        ...(after ? { id: { gt: after.id } } : {}),
      },
      orderBy: [{ id: 'asc' }],
      take: limit,
      select: fileSelect,
    });
    const last = rows[rows.length - 1];
    return {
      rows: await this.toDocuments(rows),
      next: rows.length === limit && last ? { sourceUpdatedAt: last.createdAt, id: last.id } : null,
    };
  }

  /** Конвертирует пачку `file_objects` в документы проекции с проверкой приватности ADR-0050. */
  private async toDocuments(
    rows: readonly {
      id: string;
      key: string;
      ownerId: string | null;
      version: number;
      name: string;
      mime: string;
      size: number;
      scanStatus: string;
      derivedFrom: string | null;
      createdAt: Date;
      deletedAt: Date | null;
      versions?: readonly { createdAt: Date }[];
    }[],
  ): Promise<SearchSourceDocument[]> {
    const activeRows = rows.filter(
      (row) =>
        row.deletedAt === null &&
        row.scanStatus !== 'infected' &&
        row.derivedFrom === null &&
        !isSystemFileKey(row.key),
    );
    const activeIds = activeRows.map((row) => row.id);
    // ADR-0050 fail-closed: без реестра прав считаем все файлы конфиденциальными.
    const deniedIds =
      activeIds.length === 0
        ? new Set<string>()
        : this.fileAccess
          ? await this.fileAccess.filterTextDenied(activeIds)
          : new Set(activeIds);
    const readableOcrIds = activeRows
      .filter((row) => !deniedIds.has(row.id) && Boolean(detectOcrFileKind(row.name, row.mime)))
      .map((row) => row.id);
    const excerptRows =
      this.fileTexts && readableOcrIds.length > 0
        ? await this.fileTexts.excerpts(readableOcrIds, FILE_EXCERPT_CHARS)
        : [];
    const excerpts = new Map(excerptRows.map((entry) => [entry.fileId, entry.excerpt]));

    return rows.map((row): SearchSourceDocument => {
      // Монотонная версия строки `file`: только `max(createdAt, latestVersionAt)`.
      // Удаляемый `textExtract.updatedAt` намеренно не используется, чтобы после `purgeByFileIds`
      // метка времени не откатывалась назад и `ON CONFLICT ... WHERE EXCLUDED.source_updated_at >= ...`
      // гарантированно применял перевод в `confidential = true` и очистку `body` (ADR-0050, #1833).
      const latestVersionAt = row.versions?.[0]?.createdAt ?? null;
      let effectiveUpdatedAt = row.createdAt;
      if (latestVersionAt && latestVersionAt.getTime() > effectiveUpdatedAt.getTime()) {
        effectiveUpdatedAt = latestVersionAt;
      }
      if (
        row.deletedAt !== null ||
        row.scanStatus === 'infected' ||
        row.derivedFrom !== null ||
        isSystemFileKey(row.key)
      ) {
        return {
          type: 'file',
          id: row.id,
          deleted: true,
          // Для заражённых/системных без `deletedAt` берём текущий момент, чтобы `remove()` гарантированно снёс строку.
          sourceUpdatedAt: row.deletedAt ?? new Date(),
        };
      }
      const isConfidential = deniedIds.has(row.id);
      const isOcrKind = Boolean(detectOcrFileKind(row.name, row.mime));
      const ext = fileExtension(row.name) || null;
      const body = isConfidential ? '' : (excerpts.get(row.id) ?? '');
      const attachmentFileIds = !isConfidential && isOcrKind ? [row.id] : [];

      return {
        type: 'file',
        id: row.id,
        title: row.name,
        body,
        keywords: buildFileNameKeywords(row.name),
        projectId: null,
        conversationId: null,
        counterpartyId: null,
        authorId: row.ownerId,
        participantIds: [],
        attachmentFileIds,
        confidential: isConfidential,
        aiExcluded: isConfidential,
        registered: true,
        aclKind: 'file',
        payload: {
          ext,
          mime: row.mime,
          size: Number(row.size),
          version: row.version,
        },
        sourceCreatedAt: row.createdAt,
        sourceUpdatedAt: effectiveUpdatedAt,
      };
    });
  }
}
