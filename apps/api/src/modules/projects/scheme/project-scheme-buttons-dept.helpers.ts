import { customFieldIdOfKey, type StepPickOption } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { OrgStructureReader } from '../../../core/ports/org-structure.port.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { SchemeButtonContext } from './project-scheme-buttons.helpers.js';

/**
 * Построение списков вариантов (`departments`, `field`) для связей «по кнопке» (#38 п.4):
 * вынесено из `project-scheme-buttons-picks.helpers.ts` для соблюдения лимита I5 (≤ 300 строк).
 */

/** Собирает варианты для источника `departments` (`card.quantity.source === 'departments'`, #38 п.4). */
export async function buildSchemeDepartmentPickOptions(params: {
  tx: TransactionClient;
  departmentIds: readonly string[];
  org?: OrgStructureReader;
  profiles: UserProfileReader;
  allowedUserIds?: ReadonlySet<string> | null;
  issuedByValue?: ReadonlyMap<string, { taskId: string | null; name: string | null }>;
  assignToPicked?: boolean;
  defaultAssignee?: { id: string; name: string } | null;
}): Promise<StepPickOption[]> {
  if (!params.org || params.departmentIds.length === 0) return [];
  const [depts, heads] = await Promise.all([
    params.org.departmentRefs(params.departmentIds, params.tx),
    params.org.headsOf(params.departmentIds, params.tx),
  ]);
  const headIds = [...new Set([...heads.values()].filter(Boolean))];
  const activeHeadIds = new Set<string>(
    headIds.length > 0 ? await params.profiles.filterActiveUserIds(headIds, params.tx) : [],
  );
  const refs =
    activeHeadIds.size > 0 ? await params.profiles.findRefs([...activeHeadIds], params.tx) : [];
  const nameById = new Map(refs.map((r) => [r.id, r.displayName] as const));

  return depts.map((dept) => {
    const headId = heads.get(dept.id);
    const activeHead =
      headId &&
      activeHeadIds.has(headId) &&
      (!params.allowedUserIds || params.allowedUserIds.has(headId))
        ? headId
        : null;
    return {
      value: dept.id,
      label: dept.name,
      assignee:
        params.assignToPicked === false
          ? (params.defaultAssignee ?? null)
          : activeHead
            ? { id: activeHead, name: nameById.get(activeHead) ?? '' }
            : null,
      issued: params.issuedByValue?.get(dept.id) ?? null,
      defaultChecked: false,
    };
  });
}

/** Собирает варианты для источника `field` (`card.quantity.source === 'field'`, #38 п.4). */
export function buildSchemeFieldPickOptions(
  ctx: SchemeButtonContext,
  fieldKey: string,
  issuedByValue?: ReadonlyMap<string, { taskId: string | null; name: string | null }>,
  defaultAssignee?: { id: string; name: string } | null,
): StepPickOption[] {
  const cfId = customFieldIdOfKey(fieldKey) ?? fieldKey;
  const sourceValues = {
    ...ctx.projectValues,
    ...(ctx.sourceFolder?.customFields && typeof ctx.sourceFolder.customFields === 'object'
      ? (ctx.sourceFolder.customFields as Record<string, unknown>)
      : {}),
    ...(ctx.sourceTask?.customFields ?? {}),
  };
  const raw = sourceValues[cfId];
  const values = Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === 'string' && v.length > 0)
    : typeof raw === 'string' && raw.length > 0
      ? [raw]
      : [];
  return [...new Set(values)].map((val) => ({
    value: val,
    label: ctx.optionLabels.get(val) ?? val,
    assignee: defaultAssignee ?? null,
    issued: issuedByValue?.get(val) ?? null,
    defaultChecked: true,
  }));
}
