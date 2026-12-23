/** Маршруты действий папок (#865) и workflows с двойной проверкой прав (#856). */
const PROJECT_OR_WORKFLOW_MANAGE =
  'PROJECT_SETUP_MANAGE (project) или WORKFLOW_MANAGE (task/letter) (#856)';

export const WORKFLOWS_WITHOUT_PERMISSION: Record<string, string> = {
  'GET /projects/:projectId/nodes/:nodeId/actions':
    'видимость проекта и deciders проверяет FolderActionsService (#865)',
  'POST /projects/:projectId/nodes/:nodeId/actions/:actionId/execute':
    'видимость проекта и deciders/validators проверяет FolderActionsService (#865)',
  'GET /workflows/templates':
    'WORKFLOW_MANAGE или PROJECT_SETUP_MANAGE — проверка в контроллере (#865)',
  'POST /workflows/:id/publish': PROJECT_OR_WORKFLOW_MANAGE,
  'PUT /workflows/:id/layout': PROJECT_OR_WORKFLOW_MANAGE,
  'GET /workflows/stage-names': PROJECT_OR_WORKFLOW_MANAGE,
  'GET /workflows/:workflowId/rules/states': PROJECT_OR_WORKFLOW_MANAGE,
  'GET /workflows/:workflowId/rules/:ruleId/runs': PROJECT_OR_WORKFLOW_MANAGE,
  'POST /workflows/:workflowId/rules/:ruleId/enable': PROJECT_OR_WORKFLOW_MANAGE,
  'POST /workflows/types/:id/resolve-creation':
    'доступ и право создания типа проверяет resolveType, видимость контекста — FORMULA_CELLS.evaluateBatch (#1808)',
};
