import type { UpdateKbPageInput } from '@nodus/contracts';

import { computeKbContentSha } from './kb-content.utils.js';
import type { KbPageRow } from './kb-pages.repository.types.js';

/**
 * Чистый расчёт патча и ревизии при обновлении страницы/папки БЗ (#1208).
 * Вынесен из `KbPagesService` для соблюдения I5 (≤ 300 строк).
 */

/** Результат расчёта обновления страницы для записи в БД и публикации события. */
export interface KbPageUpdatePlan {
  contentChanged: boolean;
  nextTitle: string;
  publishedJustNow: boolean;
  patch: {
    title?: string;
    contentMarkdown?: string;
    contentSha?: string;
    status?: string;
    isPinned?: boolean;
    curatorId?: string | null;
    version?: number;
    updatedById: string;
    publishedAt?: Date | null;
  };
  revision?: {
    version: number;
    title: string;
    contentMarkdown: string;
    status: string;
    changeNote: string | null;
    authorId: string;
  };
}

/** Вычисляет поля обновления `kb_pages` и опциональную новую ревизию `kb_page_revisions`. */
export function buildKbPageUpdatePlan(
  current: KbPageRow,
  lockedVersion: number,
  input: UpdateKbPageInput,
  actorId: string,
): KbPageUpdatePlan {
  const nextTitle = input.title ?? current.title;
  const nextContent = input.contentMarkdown ?? current.contentMarkdown;
  const contentChanged = nextTitle !== current.title || nextContent !== current.contentMarkdown;
  const nextStatus = input.status ?? current.status;
  const publishedJustNow = current.status !== 'published' && nextStatus === 'published';
  // Снимок ревизии пишем как при изменении текста/заголовка, так и при публикации черновика (ADR-0059).
  const shouldSnapshot = contentChanged || publishedJustNow;
  const nextVersion = shouldSnapshot ? lockedVersion + 1 : lockedVersion;

  const patch: KbPageUpdatePlan['patch'] = {
    ...(input.title !== undefined ? { title: nextTitle } : {}),
    ...(input.contentMarkdown !== undefined ? { contentMarkdown: nextContent } : {}),
    ...(shouldSnapshot
      ? {
          contentSha: computeKbContentSha(nextTitle, nextContent),
          version: nextVersion,
        }
      : {}),
    ...(input.status !== undefined ? { status: nextStatus } : {}),
    ...(publishedJustNow ? { publishedAt: new Date() } : {}),
    ...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}),
    ...(input.curatorId !== undefined ? { curatorId: input.curatorId } : {}),
    updatedById: actorId,
  };

  const revision = shouldSnapshot
    ? {
        version: nextVersion,
        title: nextTitle,
        contentMarkdown: nextContent,
        status: nextStatus,
        changeNote: input.changeNote ?? null,
        authorId: actorId,
      }
    : undefined;

  return { contentChanged, nextTitle, publishedJustNow, patch, revision };
}
