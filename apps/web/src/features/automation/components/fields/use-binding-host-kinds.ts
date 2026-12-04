import type { NumberHostKind } from '@nodus/contracts';

import { useNodeKinds } from '../../../../shared/api/node-kinds.js';
import { useProjectTypes } from '../../../../shared/api/projects-list.js';
import { useRegistries } from '../../../../shared/registries/api/registries-api.js';
import { useProcessTypes } from '../../api/automation-api.js';
import type { BindingHostKindOf } from '../../lib/field-draft.js';

/** Вид записи цели привязки (#630/#636): тип задачи → task, тип письма →
 *  letter, тип проекта → project, вид папки → node, реестр → registry_row. */
export function useBindingHostKinds(): BindingHostKindOf {
  const { data: processTypes } = useProcessTypes('include');
  const { data: projectTypes } = useProjectTypes(true);
  const { data: nodeKinds } = useNodeKinds();
  const { data: registries } = useRegistries();
  return (targetId: string): NumberHostKind | null => {
    const processType = processTypes?.find((type) => type.id === targetId);
    if (processType) return processType.category === 'letter' ? 'letter' : 'task';
    if (projectTypes?.some((type) => type.id === targetId)) return 'project';
    if (nodeKinds?.some((kind) => kind.id === targetId)) return 'node';
    if (registries?.some((reg) => reg.id === targetId)) return 'registry_row';
    return null;
  };
}
