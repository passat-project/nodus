import { useRef, useState } from 'react';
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
  // Синхронный замок + стабильный Idempotency-Key на одну попытку защищают от двойного клика (#557).
  const inFlightRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const [pending, setPending] = useState<{
    node: ProjectNode;
    action: FolderAvailableAction;
  } | null>(null);

  function ensureKey(): string {
    if (!idempotencyKeyRef.current) idempotencyKeyRef.current = crypto.randomUUID();
    return idempotencyKeyRef.current;
  }

  function run(node: ProjectNode, action: FolderAvailableAction) {
    if (execute.isPending || inFlightRef.current) return;
    const needsWindow =
      Boolean(action.form) ||
      (action.stepInputs?.length ?? 0) > 0 ||
      (action.blockedBy.length > 0 && action.canOverride);
    if (needsWindow) {
      execute.reset();
      idempotencyKeyRef.current = crypto.randomUUID();
      setPending({ node, action });
      return;
    }
    if (action.blockedBy.length > 0) {
      toast.error(`${ui.tasks.processBlockedMissing} ${gateReasonsText(action.blockedBy)}`);
      return;
    }
    inFlightRef.current = true;
    const key = ensureKey();
    execute.mutate(
      { nodeId: node.id, action, body: {}, idempotencyKey: key },
      {
        onSuccess: () => {
          idempotencyKeyRef.current = null;
        },
        onSettled: () => {
          inFlightRef.current = false;
        },
      },
    );
  }

  const closeWindow = () => {
    setPending(null);
    idempotencyKeyRef.current = null;
    inFlightRef.current = false;
    execute.reset();
  };

  const dialog = pending ? (
    <TransitionWindow
      open
      mode="live"
      transition={toWindowSource(pending.action)}
      context={toWindowContext(pending.node, definitions, refs, canEdit)}
      submitLabel={pending.action.submitLabel}
      submitting={execute.isPending}
      error={execute.error ? toWindowError(execute.error) : null}
      onCancel={closeWindow}
      onSubmit={(body, override) => {
        if (inFlightRef.current) return;
        inFlightRef.current = true;
        const payload = override
          ? { ...body, override: true as const, reason: override.reason }
          : body;
        execute.mutate(
          {
            nodeId: pending.node.id,
            action: pending.action,
            body: payload,
            idempotencyKey: ensureKey(),
          },
          {
            onSuccess: closeWindow,
            onSettled: () => {
              inFlightRef.current = false;
            },
          },
        );
      }}
    />
  ) : null;

  return {
    run,
    dialog,
    isPending: execute.isPending,
    runningActionId: execute.isPending ? (execute.variables?.action.id ?? null) : null,
  };
}
