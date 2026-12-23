/**
 * Причины осознанного отсутствия `@RequirePermissions` на маршрутах модуля «Проекты» (I8, #52, #38):
 * вынесено из `rbac-inventory.reasons.ts` для соблюдения I5 (≤ 300 значащих строк).
 */

const PROJECTS_CATALOG =
  'общие справочники модуля проектов (типы, портфели, роли типа) без персональных данных: нужны журналу, фильтрам и окну создания каждому; мутации — project.setup.manage / project.manage (#52, #38)';
const PROJECT_VISIBILITY =
  'фильтр видимости проектов в сервисе (открытые всем, секретные — участию и project.view_secret), невидимый — 404 (#52)';
const PROJECT_MANAGE =
  'права на проект в сервисе: поля/статусы — руководство проекта (руководитель и помощники) или project.manage; состав — только секретного; передача — действующий руководитель (#52)';
const PROJECT_MEMBERSHIP =
  'участие в проекте в сервисе: состав виден участникам, «Присоединиться» — не-участнику открытого, ручной состав — руководству секретного (#52)';
const PROJECT_STRUCTURE =
  'дерево проекта (#467): чтение — видимость проекта (как карточка), мутации узлов — руководство проекта или project.manage в сервисе (архив — заморозка 400)';
const PROJECT_FOLDERS_LIST =
  'список папок проекта (#435): та же видимость, что у дерева структуры (#467) — секретный не-участнику 404';

export const PROJECTS_WITHOUT_PERMISSION: Record<string, string> = {
  'GET /projects': PROJECT_VISIBILITY,
  'GET /projects/counters': PROJECT_VISIBILITY,
  'GET /projects/:id': PROJECT_VISIBILITY,
  'POST /projects/:id/view': PROJECT_VISIBILITY,
  'POST /projects/:id/pin': PROJECT_VISIBILITY,
  'DELETE /projects/:id/pin': PROJECT_VISIBILITY,
  'GET /projects/:id/history': PROJECT_VISIBILITY,
  'GET /projects/types': PROJECTS_CATALOG,
  'GET /projects/types/:typeId/roles': PROJECTS_CATALOG,
  'GET /projects/stages': PROJECTS_CATALOG,
  'GET /projects/groups': PROJECTS_CATALOG,
  'GET /projects/groups/counts': PROJECTS_CATALOG,
  'GET /projects/node-kinds': PROJECTS_CATALOG,
  'POST /projects/scheme/preview-start':
    'превью стартовых работ (#38 п.16): при указанном projectId — видимость проекта в сервисе; при создании нового проекта (без projectId) — Permission.PROJECT_CREATE в сервисе',
  'GET /projects/:id/scheme': PROJECT_VISIBILITY,
  'PUT /projects/:id/scheme':
    'правка схемы идущего проекта (#38 п.15): проверяется в сервисе — project.setup.manage или руководитель проекта (помощники не допускаются)',
  'PUT /projects/:id/scheme/layout':
    'визуальная раскладка схемы идущего проекта (#1376): та же проверка прав в сервисе — project.setup.manage или руководитель проекта (помощники не допускаются)',
  'GET /projects/:id/members': PROJECT_MEMBERSHIP,
  'GET /projects/:id/external-task-members': PROJECT_MEMBERSHIP,
  'GET /projects/:id/transitions': PROJECT_VISIBILITY,
  'POST /projects/:id/transitions/:transitionId': PROJECT_VISIBILITY,
  'GET /projects/:id/actions': PROJECT_VISIBILITY,
  'POST /projects/:id/actions/:actionId/press': PROJECT_VISIBILITY,
  'GET /projects/:id/secret-preview': PROJECT_MEMBERSHIP,
  'PATCH /projects/:id': PROJECT_MANAGE,
  'POST /projects/:id/archive': PROJECT_MANAGE,
  'POST /projects/:id/unarchive': PROJECT_MANAGE,
  'POST /projects/:id/transfer': PROJECT_MANAGE,
  'POST /projects/:id/members': PROJECT_MEMBERSHIP,
  'DELETE /projects/:id/members/:userId': PROJECT_MEMBERSHIP,
  'POST /projects/:id/join': PROJECT_MEMBERSHIP,
  'POST /projects/:id/leave': PROJECT_MEMBERSHIP,
  'GET /projects/:id/structure': PROJECT_STRUCTURE,
  'GET /projects/nodes/:nodeId': PROJECT_STRUCTURE,
  'GET /projects/:id/folders': PROJECT_FOLDERS_LIST,
  'GET /projects/:id/custom-fields/:fieldId/formula': PROJECT_VISIBILITY,
  'PUT /projects/:id/custom-fields/:fieldId/formula': PROJECT_MANAGE,
  'DELETE /projects/:id/custom-fields/:fieldId/formula': PROJECT_MANAGE,
  'GET /projects/:id/nodes/:nodeId/custom-fields/:fieldId/formula': PROJECT_STRUCTURE,
  'PUT /projects/:id/nodes/:nodeId/custom-fields/:fieldId/formula': PROJECT_STRUCTURE,
  'DELETE /projects/:id/nodes/:nodeId/custom-fields/:fieldId/formula': PROJECT_STRUCTURE,
  'POST /projects/:id/nodes': PROJECT_STRUCTURE,
  'POST /projects/:id/nodes/batch': PROJECT_STRUCTURE,
  'PATCH /projects/:id/nodes/:nodeId': PROJECT_STRUCTURE,
  'POST /projects/:id/nodes/:nodeId/move': PROJECT_STRUCTURE,
  'POST /projects/:id/nodes/:nodeId/move-preview': PROJECT_STRUCTURE,
  'DELETE /projects/:id/nodes/:nodeId': PROJECT_STRUCTURE,
};
