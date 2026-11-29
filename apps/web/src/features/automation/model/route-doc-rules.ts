import type { WorkflowDraftDocument, WorkflowRule } from '@nodus/contracts';
import { RULE_LIMITS } from '@nodus/contracts';

/**
 * Правила процесса в документе маршрута (#448): список `document.rules`,
 * порядок списка = порядок выполнения на одно событие. Операции чистые;
 * стор оборачивает их историей (undo) так же, как действия.
 */
function rulesOf(doc: WorkflowDraftDocument): WorkflowRule[] {
  return doc.rules ?? [];
}

export function newRule(id: string, name: string): WorkflowRule {
  return {
    id,
    name,
    enabled: true,
    ownerId: null,
    event: { kind: 'record_created' },
    conditions: [],
    steps: [],
    onAutomation: false,
  };
}

export function addRule(
  doc: WorkflowDraftDocument,
  name: string,
): { doc: WorkflowDraftDocument; id: string } | null {
  if (rulesOf(doc).length >= RULE_LIMITS.rules) return null;
  const id = globalThis.crypto.randomUUID();
  return { doc: { ...doc, rules: [...rulesOf(doc), newRule(id, name)] }, id };
}

export function patchRule(
  doc: WorkflowDraftDocument,
  id: string,
  patch: Partial<Omit<WorkflowRule, 'id'>>,
): WorkflowDraftDocument {
  return {
    ...doc,
    rules: rulesOf(doc).map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)),
  };
}

export function removeRule(doc: WorkflowDraftDocument, id: string): WorkflowDraftDocument {
  return { ...doc, rules: rulesOf(doc).filter((rule) => rule.id !== id) };
}

export function moveRule(
  doc: WorkflowDraftDocument,
  id: string,
  targetIndex: number,
): WorkflowDraftDocument {
  const rules = [...rulesOf(doc)];
  const from = rules.findIndex((rule) => rule.id === id);
  if (from < 0 || targetIndex < 0 || targetIndex >= rules.length || from === targetIndex)
    return doc;
  const [rule] = rules.splice(from, 1);
  rules.splice(targetIndex, 0, rule!);
  return { ...doc, rules };
}

export interface RouteDocRuleOps {
  addRule: () => string | null;
  patchRule: (id: string, patch: Partial<Omit<WorkflowRule, 'id'>>) => void;
  removeRule: (id: string) => void;
  moveRule: (id: string, targetIndex: number) => void;
}

export function createRuleOps(args: {
  getDocument: () => WorkflowDraftDocument;
  commitDoc: (doc: WorkflowDraftDocument, coalesce?: string) => void;
  newName: string;
}): RouteDocRuleOps {
  const { getDocument, commitDoc, newName } = args;
  return {
    addRule: () => {
      const result = addRule(getDocument(), newName);
      if (!result) return null;
      commitDoc(result.doc);
      return result.id;
    },
    patchRule: (id, patch) => commitDoc(patchRule(getDocument(), id, patch), `${id}:rule`),
    removeRule: (id) => commitDoc(removeRule(getDocument(), id)),
    moveRule: (id, targetIndex) => commitDoc(moveRule(getDocument(), id, targetIndex)),
  };
}
