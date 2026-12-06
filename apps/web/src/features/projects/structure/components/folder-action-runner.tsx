import { useState } from 'react';
import {
  ui,
  type CustomFieldDefinition,
  type CustomFieldRef,
  type FolderAvailableAction,
  type ProjectNode,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import { gateReasonsText } from '../../../../shared/tasks/transition-error.js';
import {
  TransitionWindow,
  type WindowSource,
} from '../../../../shared/workflow/transition-window/transition-window.js';
import type {
  TransitionWindowContext,
  TransitionWindowError,
} from '../../../../shared/workflow/transition-window/window-context.js';
import { useExecuteFolderAction } from '../api/folder-actions-api.js';

function toWindowSource(action: FolderAvailableAction): WindowSource {
  return {
    id: action.id,
    name: action.name,
    form: action.form,
    ...(action.formPrefill ? { formPrefill: action.formPrefill } : {}),
    ...(action.stepInputs ? { stepInputs: action.stepInputs } : {}),
    validators: action.validators,
    blockedBy: action.blockedBy,
    canOverride: action.canOverride,
  };
}

function toWindowContext(
  node: ProjectNode,
  definitions: readonly CustomFieldDefinition[],
  refs: readonly CustomFieldRef[],
  canEdit: boolean,
): TransitionWindowContext {
  return {
    entityId: node.id,
    conversationId: null,
    currentStageName: '',
    fields: {
      description: '',
      deadline: null,
      assigneeId: null,
      plannedMinutes: null,
      customFields: node.customFields,
    },
    spentMinutes: 0,
    lastResult: null,
    access: { canEdit, canLogTime: false, canCheck: false },
    submission: null,
    scope: 'entity',
    customFieldDefinitions: definitions,
    customFieldRefs: refs,
  };
}

function toWindowError(error: unknown): TransitionWindowError | null {
  if (error instanceof ApiError && error.details && typeof error.details === 'object') {
    const details = error.details as Record<string, unknown>;
    return {
      ...(Array.isArray(details.missing) ? { missing: details.missing as string[] } : {}),
      ...(Array.isArray(details.reasons)
        ? { reasons: details.reasons as TransitionWindowError['reasons'] }
        : {}),
    };
  }
  return null;
}

/**
 * Запуск действий папки без смены статуса (#865):
 * переиспользует общий `TransitionWindow` для действий с окном, `stepInputs`
 * или обходом проверок; действия без окна выполняет сразу в один клик.
 */
export function useFolderActionRunner({
  projectId,
  definitions,
  refs,
  canEdit,
}: {
  projectId: string;
  definitions: readonly CustomFieldDefinition[];
  refs: readonly CustomFieldRef[];
  canEdit: boolean;
}) {
  const execute = useExecuteFolderAction(projectId);
  const [pending, setPending] = useState<{
    node: ProjectNode;
    action: FolderAvailableAction;
  } | null>(null);

  function run(node: ProjectNode, action: FolderAvailableAction) {
    if (execute.isPending) return;
    const needsWindow =
      Boolean(action.form) ||
      (action.stepInputs?.length ?? 0) > 0 ||
      (action.blockedBy.length > 0 && action.canOverride);
    if (needsWindow) {
      execute.reset();
      setPending({ node, action });
      return;
    }
    if (action.blockedBy.length > 0) {
      toast.error(`${ui.tasks.processBlockedMissing} ${gateReasonsText(action.blockedBy)}`);
      return;
    }
    execute.mutate({ nodeId: node.id, action, body: {} });
  }

  const closeWindow = () => {
    setPending(null);
    execute.reset();
  };

  const dialog = pending ? (
    <TransitionWindow
      open
      mode="live"
      transition={toWindowSource(pending.action)}
      context={toWindowContext(pending.node, definitions, refs, canEdit)}
      submitting={execute.isPending}
      error={execute.error ? toWindowError(execute.error) : null}
      onCancel={closeWindow}
      onSubmit={(body) =>
        execute.mutate(
          { nodeId: pending.node.id, action: pending.action, body },
          { onSuccess: closeWindow },
        )
      }
    />
  ) : null;

  return {
    run,
    dialog,
    isPending: execute.isPending,
    runningActionId: execute.isPending ? (execute.variables?.action.id ?? null) : null,
  };
}
