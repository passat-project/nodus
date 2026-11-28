import type { WorkflowDraftTransition } from '@nodus/contracts';

import { useRouteDocStore } from '../../../model/route-doc-store.js';

type Rules = WorkflowDraftTransition['rules'];

/** Правки правил кнопки-перехода или действия (#633, #635): одна точка на
 *  все разделы окна настроек — действие правится `patchAction`, кнопка —
 *  `patchTransition`; неизменённые правила стор не трогают (без пустого
 *  шага истории). */
export function usePatchRules(
  owner: Pick<WorkflowDraftTransition, 'id' | 'rules'>,
  kind: 'transition' | 'action' = 'transition',
) {
  return (next: Rules) => {
    if (next === owner.rules) return;
    const store = useRouteDocStore.getState();
    if (kind === 'action') store.patchAction(owner.id, { rules: next });
    else store.patchTransition(owner.id, { rules: next });
  };
}
