/**
 * Исключения RBAC-инвентаризации для модуля «База знаний» (#1208, вынесено из
 * `rbac-inventory.reasons.ts` по лимиту строк I5).
 */
const KB_ACCESS =
  'база знаний (#1208, ADR-0059): двухслойная политика доступа в KbAccessService — глобальные ' +
  'права kb.space.create / kb.manage_all + правила уровня корпоративной БЗ (роли, отделы с ' +
  'подотделами, люди) или видимость/участие/архивность проекта (секретный проект скрыт даже от kb.manage_all)';

export const KB_WITHOUT_PERMISSION: Record<string, string> = {
  'GET /kb/spaces': KB_ACCESS,
  'POST /kb/spaces': KB_ACCESS,
  'GET /kb/spaces/:spaceId': KB_ACCESS,
  'PATCH /kb/spaces/:spaceId': KB_ACCESS,
  'PUT /kb/spaces/:spaceId/access': KB_ACCESS,
  'POST /kb/spaces/:spaceId/archive': KB_ACCESS,
  'POST /kb/spaces/:spaceId/restore': KB_ACCESS,
  'GET /kb/projects/:projectId': KB_ACCESS,
  'POST /kb/projects/:projectId/links': KB_ACCESS,
  'DELETE /kb/projects/:projectId/links/:spaceId': KB_ACCESS,
  'GET /kb/spaces/:spaceId/tree': KB_ACCESS,
  'GET /kb/spaces/:spaceId/search': KB_ACCESS,
  'POST /kb/spaces/:spaceId/pages': KB_ACCESS,
  'GET /kb/pages/:pageId': KB_ACCESS,
  'PATCH /kb/pages/:pageId': KB_ACCESS,
  'POST /kb/pages/:pageId/move': KB_ACCESS,
  'POST /kb/pages/:pageId/archive': KB_ACCESS,
  'POST /kb/pages/:pageId/restore': KB_ACCESS,
  'DELETE /kb/pages/:pageId': KB_ACCESS,
  'GET /kb/pages/:pageId/revisions': KB_ACCESS,
  'GET /kb/pages/:pageId/revisions/:version': KB_ACCESS,
  'POST /kb/pages/:pageId/revisions/:version/restore': KB_ACCESS,
  'POST /kb/pages/:pageId/files': KB_ACCESS,
  'DELETE /kb/pages/:pageId/files/:fileId': KB_ACCESS,
};
