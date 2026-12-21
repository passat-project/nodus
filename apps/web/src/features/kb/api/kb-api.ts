import type {
  CreateKbPageInput,
  CreateKbSpaceInput,
  KbPageAttachment,
  KbPageDetail,
  KbPageRevisionDetail,
  KbPageRevisionList,
  KbProjectKnowledge,
  KbSpaceDetail,
  KbSpaceKind,
  KbSpaceListResponse,
  KbSpaceSearchResponse,
  KbTreeResponse,
  MoveKbPageInput,
  UpdateKbPageInput,
  UpdateKbSpaceAccessInput,
  UpdateKbSpaceInput,
} from '@nodus/contracts';

import { api, apiUpload } from '../../../shared/api-client.js';

/**
 * Типизированные вызовы HTTP API модуля «База знаний» (`/api/v1/kb/*`) (#1208).
 */

/** Запрашивает список доступных пользователю баз знаний. */
export function fetchKbSpaces(params?: {
  kind?: KbSpaceKind;
  includeArchived?: boolean;
}): Promise<KbSpaceListResponse> {
  const qs = new URLSearchParams();
  if (params?.kind) qs.set('kind', params.kind);
  if (params?.includeArchived) qs.set('includeArchived', 'true');
  const query = qs.toString();
  return api<KbSpaceListResponse>(`/kb/spaces${query ? `?${query}` : ''}`);
}

/** Запрашивает карточку базы знаний (с правилами доступа при `canManage`). */
export function fetchKbSpace(spaceId: string): Promise<KbSpaceDetail> {
  return api<KbSpaceDetail>(`/kb/spaces/${spaceId}`);
}

/** Создаёт корпоративную или проектную базу знаний. */
export function createKbSpace(input: CreateKbSpaceInput): Promise<KbSpaceDetail> {
  return api<KbSpaceDetail>('/kb/spaces', { method: 'POST', body: input });
}

/** Обновляет настройки и оформление базы знаний. */
export function updateKbSpace(spaceId: string, input: UpdateKbSpaceInput): Promise<KbSpaceDetail> {
  return api<KbSpaceDetail>(`/kb/spaces/${spaceId}`, { method: 'PATCH', body: input });
}

/** Полностью обновляет матрицу доступа корпоративной базы знаний. */
export function updateKbSpaceAccess(
  spaceId: string,
  input: UpdateKbSpaceAccessInput,
): Promise<KbSpaceDetail> {
  return api<KbSpaceDetail>(`/kb/spaces/${spaceId}/access`, { method: 'PUT', body: input });
}

/** Архивирует базу знаний. */
export function archiveKbSpace(spaceId: string): Promise<KbSpaceDetail> {
  return api<KbSpaceDetail>(`/kb/spaces/${spaceId}/archive`, { method: 'POST' });
}

/** Восстанавливает базу знаний из архива. */
export function restoreKbSpace(spaceId: string): Promise<KbSpaceDetail> {
  return api<KbSpaceDetail>(`/kb/spaces/${spaceId}/restore`, { method: 'POST' });
}

/** Запрашивает собственную БЗ проекта и подключённые корпоративные справочники. */
export function fetchProjectKb(projectId: string): Promise<KbProjectKnowledge> {
  return api<KbProjectKnowledge>(`/kb/projects/${projectId}`);
}

/** Подключает корпоративную базу-ярлык к проекту. */
export function linkProjectKbSpace(
  projectId: string,
  spaceId: string,
): Promise<KbProjectKnowledge> {
  return api<KbProjectKnowledge>(`/kb/projects/${projectId}/links`, {
    method: 'POST',
    body: { spaceId },
  });
}

/** Отключает корпоративную базу-ярлык от проекта. */
export function unlinkProjectKbSpace(projectId: string, spaceId: string): Promise<void> {
  return api<void>(`/kb/projects/${projectId}/links/${spaceId}`, { method: 'DELETE' });
}

/** Загружает дерево папок и статей базы знаний. */
export function fetchKbTree(spaceId: string, includeArchived = false): Promise<KbTreeResponse> {
  const qs = includeArchived ? '?includeArchived=true' : '';
  return api<KbTreeResponse>(`/kb/spaces/${spaceId}/tree${qs}`);
}

/** Ищет статьи внутри открытой базы знаний. */
export function searchKbSpace(spaceId: string, q: string): Promise<KbSpaceSearchResponse> {
  const qs = new URLSearchParams({ q });
  return api<KbSpaceSearchResponse>(`/kb/spaces/${spaceId}/search?${qs.toString()}`);
}

/** Создаёт статью или папку в базе знаний. */
export function createKbPage(spaceId: string, input: CreateKbPageInput): Promise<KbPageDetail> {
  return api<KbPageDetail>(`/kb/spaces/${spaceId}/pages`, { method: 'POST', body: input });
}

/** Загружает полную карточку статьи/папки. */
export function fetchKbPage(pageId: string): Promise<KbPageDetail> {
  return api<KbPageDetail>(`/kb/pages/${pageId}`);
}

/** Обновляет заголовок, текст, статус или закрепление статьи. */
export function updateKbPage(pageId: string, input: UpdateKbPageInput): Promise<KbPageDetail> {
  return api<KbPageDetail>(`/kb/pages/${pageId}`, { method: 'PATCH', body: input });
}

/** Перемещает или переупорядочивает узел в дереве базы знаний. */
export function moveKbPage(pageId: string, input: MoveKbPageInput): Promise<KbTreeResponse> {
  return api<KbTreeResponse>(`/kb/pages/${pageId}/move`, { method: 'POST', body: input });
}

/** Архивирует статью или папку с поддеревом. */
export function archiveKbPage(pageId: string): Promise<KbPageDetail> {
  return api<KbPageDetail>(`/kb/pages/${pageId}/archive`, { method: 'POST' });
}

/** Восстанавливает статью или папку из архива. */
export function restoreKbPage(pageId: string): Promise<KbPageDetail> {
  return api<KbPageDetail>(`/kb/pages/${pageId}/restore`, { method: 'POST' });
}

/** Удаляет пустой черновик или архивный узел навсегда. */
export function deleteKbPage(pageId: string): Promise<void> {
  return api<void>(`/kb/pages/${pageId}`, { method: 'DELETE' });
}

/** Загружает историю версий статьи. */
export function fetchKbRevisions(pageId: string): Promise<KbPageRevisionList> {
  return api<KbPageRevisionList>(`/kb/pages/${pageId}/revisions`);
}

/** Загружает конкретную ревизию статьи для просмотра. */
export function fetchKbRevision(pageId: string, version: number): Promise<KbPageRevisionDetail> {
  return api<KbPageRevisionDetail>(`/kb/pages/${pageId}/revisions/${version}`);
}

/** Восстанавливает статью из указанной версии (создаёт новую версию). */
export function restoreKbRevision(
  pageId: string,
  version: number,
  expectedVersion?: number,
): Promise<KbPageDetail> {
  return api<KbPageDetail>(`/kb/pages/${pageId}/revisions/${version}/restore`, {
    method: 'POST',
    ...(expectedVersion !== undefined ? { body: { expectedVersion } } : {}),
  });
}

/**
 * Загружает изображение или файл статьи через multipart (`size` строго ДО `file`, ADR-0013).
 */
export function uploadKbPageFile(
  pageId: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<KbPageAttachment> {
  const form = new FormData();
  // Контракт @fastify/multipart: текстовые поля обязаны идти раньше файловой части.
  form.append('size', String(file.size));
  form.append('file', file, file.name);
  return apiUpload<KbPageAttachment>(`/kb/pages/${pageId}/files`, form, {
    onProgress,
    mswBypassIfLive: 'kb',
  });
}

/** Отвязывает файл от статьи. */
export function deleteKbPageFile(pageId: string, fileId: string): Promise<void> {
  return api<void>(`/kb/pages/${pageId}/files/${fileId}`, { method: 'DELETE' });
}
