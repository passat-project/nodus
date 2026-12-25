import { useRef, useState } from 'react';
import {
  splitTransitionBlockers,
  type CustomFieldDefinition,
  type CustomFieldRef,
  type FolderAvailableAction,
  type ProjectNode,
} from '@nodus/contracts';

import { ApiError } from '../../../../shared/api-client.js';
import { BlockedTransitionDialog } from '../../../../shared/workflow/transition-window/blocked-transition-dialog.js';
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
 * Запуск действий папки без смены статуса (#865, #1453):
 * - окно, `stepInputs` или только вводные гейты (`fields_required` при праве редактирования) → `TransitionWindow`;
 * - внешние блокеры без окна → `BlockedTransitionDialog` с причинами и обходом для админа;
 * - свободное действие → сразу в один клик.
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
  const idempotencyKeyRef = useRef<{ sig: string; key: string } | null>(null);
  const [pending, setPending] = useState<{
    node: ProjectNode;
    action: FolderAvailableAction;
  } | null>(null);
  const [blocked, setBlocked] = useState<{
    node: ProjectNode;
    action: FolderAvailableAction;
  } | null>(null);

  /** Возвращает стабильный ключ идемпотентности для той же пары (папка, действие, тело), генерируя новый при изменении. */
  function ensureKey(nodeId: string, actionId: string, body: unknown): string {
    const sig = `${nodeId}:${actionId}:${JSON.stringify(body)}`;
    if (!idempotencyKeyRef.current || idempotencyKeyRef.current.sig !== sig) {
      idempotencyKeyRef.current = { sig, key: crypto.randomUUID() };
    }
    return idempotencyKeyRef.current.key;
  }

  /** Сбрасывает ключ идемпотентности на 4xx, чтобы исправленная повторная отправка не конфликтовала на сервере. */
  function handleError(error: unknown) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      idempotencyKeyRef.current = null;
    }
  }

  function run(node: ProjectNode, action: FolderAvailableAction) {
    if (execute.isPending || inFlightRef.current) return;
    if (action.form || (action.stepInputs?.length ?? 0) > 0) {
      execute.reset();
      idempotencyKeyRef.current = null;
      setPending({ node, action });
      return;
    }
    if (action.blockedBy.length > 0) {
      const { windowFixable, external } = splitTransitionBlockers(action.blockedBy, {
        canEdit,
        canLogTime: false,
        canCheck: false,
      });
      execute.reset();
      idempotencyKeyRef.current = null;
      if (windowFixable.length > 0 && external.length === 0) {
        setPending({ node, action });
      } else {
        setBlocked({ node, action });
      }
      return;
    }
    inFlightRef.current = true;
    const key = ensureKey(node.id, action.id, {});
    execute.mutate(
      { nodeId: node.id, action, body: {}, idempotencyKey: key },
      {
        onSuccess: () => {
          idempotencyKeyRef.current = null;
        },
        onError: handleError,
        onSettled: () => {
          inFlightRef.current = false;
        },
      },
    );
  }

  const closeWindow = () => {
    setPending(null);
    setBlocked(null);
    idempotencyKeyRef.current = null;
    inFlightRef.current = false;
    execute.reset();
  };

  const dialog = (
    <>
      {pending ? (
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
                idempotencyKey: ensureKey(pending.node.id, pending.action.id, payload),
              },
              {
                onSuccess: closeWindow,
                onError: handleError,
                onSettled: () => {
                  inFlightRef.current = false;
                },
              },
            );
          }}
        />
      ) : null}
      <BlockedTransitionDialog
        title={blocked?.action.name ?? null}
        reasons={blocked?.action.blockedBy ?? []}
        canOverride={blocked?.action.canOverride ?? false}
        submitting={execute.isPending}
        onClose={closeWindow}
        onOverride={(reason) => {
          if (!blocked || inFlightRef.current) return;
          inFlightRef.current = true;
          const payload = { override: true as const, reason };
          execute.mutate(
            {
              nodeId: blocked.node.id,
              action: blocked.action,
              body: payload,
              idempotencyKey: ensureKey(blocked.node.id, blocked.action.id, payload),
            },
            {
              onSuccess: closeWindow,
              onError: handleError,
              onSettled: () => {
                inFlightRef.current = false;
              },
            },
          );
        }}
      />
    </>
  );

  return {
    run,
    dialog,
    isPending: execute.isPending,
    runningActionId: execute.isPending ? (execute.variables?.action.id ?? null) : null,
  };
}
