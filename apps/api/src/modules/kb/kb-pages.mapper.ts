import { Inject, Injectable } from '@nestjs/common';
import {
  KB_FILE_TOKEN_PREFIX,
  type KbPageAttachment,
  type KbPageBreadcrumb,
  type KbPageDetail,
  type KbPageKind,
  type KbPageRevisionDetail,
  type KbPageRevisionSummary,
  type KbPageStatus,
  type KbSpaceAccessState,
  type KbSpaceKind,
  type KbTreeItem,
  type UserRef,
} from '@nodus/contracts';

import { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../core/ports/file-object-reader.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import type {
  KbPageRow,
  KbRevisionRow,
  KbRevisionSummaryRow,
  KbTreeNodeRow,
} from './kb-pages.repository.js';

/**
 * Сборщик DTO страниц, узлов дерева, вложений и ревизий модуля «База знаний» (#1208).
 * Подписывает только файлы из `kb_page_files` через `SignedUrlService.fileContentUrl` (защита от IDOR).
 */
@Injectable()
export class KbPagesMapper {
  constructor(
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(FILE_OBJECT_READER) private readonly fileObjects: FileObjectReader,
    private readonly signedUrls: SignedUrlService,
  ) {}

  /** Преобразует запись БД в узел дерева `KbTreeItem`. */
  toTreeItem(row: KbTreeNodeRow): KbTreeItem {
    return {
      id: row.id,
      spaceId: row.spaceId,
      parentId: row.parentId,
      kind: row.kind as KbPageKind,
      title: row.title,
      status: row.status as KbPageStatus,
      sortOrder: row.sortOrder,
      isPinned: row.isPinned,
      curatorId: row.curatorId,
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** Собирает полную карточку статьи `KbPageDetail` с пользователями, крошками и файлами. */
  async toPageDetail(
    row: KbPageRow,
    access: KbSpaceAccessState,
    breadcrumbs: KbPageBreadcrumb[],
  ): Promise<KbPageDetail> {
    const userIds = [
      ...new Set(
        [row.authorId, row.updatedById, row.curatorId].filter((id): id is string => Boolean(id)),
      ),
    ];
    const fileIds = row.files.map((item) => item.fileId);

    const [userRefs, fileRefs] = await Promise.all([
      userIds.length > 0 ? this.users.findRefs(userIds) : Promise.resolve([]),
      fileIds.length > 0 ? this.fileObjects.refs(fileIds) : Promise.resolve([]),
    ]);

    const userMap = new Map<string, UserRef>(userRefs.map((ref) => [ref.id, ref]));
    const fileMap = new Map(fileRefs.map((ref) => [ref.id, ref]));

    const attachments: KbPageAttachment[] = [];
    for (const binding of row.files) {
      const meta = fileMap.get(binding.fileId);
      if (!meta) continue;
      attachments.push({
        fileId: meta.id,
        token: `${KB_FILE_TOKEN_PREFIX}${meta.id}`,
        name: meta.name,
        mime: meta.mime,
        size: meta.size,
        url: this.signedUrls.fileContentUrl(meta.id),
        createdAt: binding.createdAt.toISOString(),
      });
    }

    return {
      id: row.id,
      spaceId: row.spaceId,
      spaceName: row.space.name,
      spaceKind: row.space.kind as KbSpaceKind,
      projectId: row.space.projectId,
      parentId: row.parentId,
      kind: row.kind as KbPageKind,
      title: row.title,
      contentMarkdown: row.contentMarkdown,
      contentSha: row.contentSha,
      status: row.status as KbPageStatus,
      sortOrder: row.sortOrder,
      isPinned: row.isPinned,
      version: row.version,
      author: userMap.get(row.authorId) ?? null,
      updatedBy: userMap.get(row.updatedById) ?? null,
      curator: row.curatorId ? (userMap.get(row.curatorId) ?? null) : null,
      breadcrumbs,
      attachments,
      publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      access,
    };
  }

  /** Преобразует список ревизий в `KbPageRevisionSummary[]` с гидратацией авторов. */
  async toRevisionSummaries(
    rows: readonly KbRevisionSummaryRow[],
  ): Promise<KbPageRevisionSummary[]> {
    if (rows.length === 0) return [];
    const authorIds = [...new Set(rows.map((row) => row.authorId))];
    const userRefs = await this.users.findRefs(authorIds);
    const userMap = new Map<string, UserRef>(userRefs.map((ref) => [ref.id, ref]));
    return rows.map((row) => ({
      id: row.id,
      pageId: row.pageId,
      version: row.version,
      title: row.title,
      status: row.status as KbPageStatus,
      changeNote: row.changeNote,
      author: userMap.get(row.authorId) ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /** Преобразует одну ревизию в `KbPageRevisionDetail` с телом Markdown. */
  async toRevisionDetail(row: KbRevisionRow): Promise<KbPageRevisionDetail> {
    const summaries = await this.toRevisionSummaries([row]);
    const summary = summaries[0]!;
    return {
      ...summary,
      contentMarkdown: row.contentMarkdown,
    };
  }
}
