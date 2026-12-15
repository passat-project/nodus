import { useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Folder } from 'lucide-react';
import type {
  CustomFieldRef,
  CustomFieldValue,
  CustomFieldValues,
  NodeKind,
  ProjectFolderTree,
} from '@nodus/contracts';
import {
  allowedChildTreeNodes,
  effectiveNodeForm,
  ErrorCode,
  isFolderTreeActive,
  missingNodeFields,
  NODE_LIMITS,
  ui,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../../../shared/api-client.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { useBatchCreateNodes, useCreateNode } from '../api/structure-api.js';
import { useRefreshNodeKinds } from '../../node-kinds/api/node-kinds-api.js';
import { NodeBatchFields } from './node-batch-fields.js';
import { NodeCreateFields } from './node-form-fields.js';
import {
  buildNodeBatchNames,
  filterValuesForNodeKind,
  kindRequiresCode,
  NodeKindSelect,
  NodeTreeNodeSelect,
} from './node-create-kind-select.js';

/**
 * Окно «Создать папку» (#556, §4c; ревизия #631): вид первым → название →
 * атрибуты формы слотами «по желанию / обязательно» — код папки идёт
 * обычным атрибутом «Код». «Создать» неактивна, пока не заполнены
 * обязательные; сервер проверяет то же (422 подсвечивает поля). Пачка —
 * шеврон этого же окна, недоступна у вида с обязательным «Кодом» (В1).
 */
export function NodeCreateDialog({
  projectId,
  parent,
  kinds,
  folderTree,
  canSetup,
  onClose,
}: {
  projectId: string;
  parent: { id: string; name: string; treeNodeId?: string | null } | null;
  kinds: NodeKind[];
  folderTree?: ProjectFolderTree | null;
  canSetup: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const active = kinds.filter((kind) => kind.archivedAt === null);
  const definitions = useCustomFieldDefinitions('node');
  const create = useCreateNode(projectId);
  const batch = useBatchCreateNodes(projectId);
  const refreshKinds = useRefreshNodeKinds();

  // Закон дерева (#468 п.3): при активном дереве и родителе из дерева (или корне)
  // разрешены только дочерние узлы дерева данного уровня.
  const treeActive =
    isFolderTreeActive(folderTree) && (parent === null || (parent.treeNodeId ?? null) !== null);
  const treeOptions = useMemo(
    () => (treeActive ? allowedChildTreeNodes(folderTree, parent?.treeNodeId ?? null) : []),
    [treeActive, folderTree, parent?.treeNodeId],
  );
  const [treeNodeId, setTreeNodeId] = useState(treeOptions[0]?.id ?? '');
  const selectedTreeNode = treeActive
    ? (treeOptions.find((n) => n.id === treeNodeId) ?? treeOptions[0] ?? null)
    : null;

  const [kindId, setKindId] = useState(selectedTreeNode?.kindId ?? active[0]?.id ?? '');
  const [name, setName] = useState('');
  const [values, setValues] = useState<CustomFieldValues>(() => ({
    ...(selectedTreeNode?.presetFields ?? {}),
  }));
  const [refs, setRefs] = useState<CustomFieldRef[]>([]);
  const [errors, setErrors] = useState<ReadonlySet<string>>(new Set());
  const [batchOpen, setBatchOpen] = useState(false);
  const [prefix, setPrefix] = useState('');
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState('3');

  const kind = treeActive
    ? (active.find((entry) => entry.id === selectedTreeNode?.kindId) ?? null)
    : (active.find((entry) => entry.id === kindId) ?? active[0] ?? null);
  const form = useMemo(
    () => (kind ? effectiveNodeForm(kind, definitions.data ?? []) : null),
    [kind, definitions.data],
  );
  const codeRequired = kindRequiresCode(kind, definitions.data);
  // Гарантируем отключение пакетного режима при обязательном «Коде» даже во время догрузки definitions (#1530).
  const effectiveBatchOpen = batchOpen && !codeRequired;
  useEffect(() => {
    if (codeRequired && batchOpen) setBatchOpen(false);
  }, [codeRequired, batchOpen]);
  const closeBatchOnRestrictedKind = (nextKindId: string | undefined): void => {
    if (
      nextKindId &&
      kindRequiresCode(
        active.find((k) => k.id === nextKindId),
        definitions.data,
      )
    )
      setBatchOpen(false);
  };
  function handleKindChange(id: string): void {
    const next = active.find((entry) => entry.id === id);
    setValues((prev) => filterValuesForNodeKind(prev, next, definitions.data));
    setKindId(id);
    setErrors(new Set());
    closeBatchOnRestrictedKind(next?.id);
  }
  const missing = form ? missingNodeFields(form, { customFields: values }) : [];
  const names = useMemo(
    () => (effectiveBatchOpen ? buildNodeBatchNames(prefix, from, to) : []),
    [effectiveBatchOpen, prefix, from, to],
  );

  const canSubmit = kind
    ? effectiveBatchOpen
      ? names.length > 0 && missing.length === 0
      : name.trim().length > 0 && missing.length === 0
    : false;
  const pending = create.isPending || batch.isPending;

  function onChange(fieldId: string, value: CustomFieldValue | null, picked?: CustomFieldRef[]) {
    setValues((prev) => {
      const next = { ...prev };
      if (value === null) delete next[fieldId];
      else next[fieldId] = value;
      return next;
    });
    if (picked?.length) {
      setRefs((prev) => {
        const map = new Map(prev.map((ref) => [`${ref.kind}:${ref.id}`, ref]));
        for (const ref of picked) map.set(`${ref.kind}:${ref.id}`, ref);
        return [...map.values()];
      });
    }
    setErrors((prev) => {
      if (!prev.has(fieldId)) return prev;
      const next = new Set(prev);
      next.delete(fieldId);
      return next;
    });
  }

  function onRuleError(error: unknown) {
    if (!(error instanceof ApiError)) return;
    if (error.code === ErrorCode.PROJECT_NODE_FIELDS_REQUIRED) {
      const fields = (error.details?.fields as string[] | undefined) ?? [];
      setErrors(new Set(fields.map((key) => key.slice('cf.'.length))));
      refreshKinds();
    }
  }

  function submit() {
    if (!canSubmit || !kind) return;
    if (effectiveBatchOpen) {
      batch.mutate(
        {
          parentId: parent?.id ?? null,
          kindId: kind.id,
          ...(selectedTreeNode ? { treeNodeId: selectedTreeNode.id } : {}),
          names,
          ...(Object.keys(values).length > 0 ? { customFields: values } : {}),
        },
        { onSuccess: onClose, onError: onRuleError },
      );
      return;
    }
    create.mutate(
      {
        parentId: parent?.id ?? null,
        kindId: kind.id,
        ...(selectedTreeNode ? { treeNodeId: selectedTreeNode.id } : {}),
        name: name.trim(),
        ...(Object.keys(values).length > 0 ? { customFields: values } : {}),
      },
      { onSuccess: onClose, onError: onRuleError },
    );
  }

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent
        className="max-w-md"
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{ui.structure.createNode}</DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-3">
          {/* «Куда создаём» — строка контекста, а не метка над полями. */}
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Folder className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            {parent ? `${ui.structure.nodeParent}: ${parent.name}` : ui.structure.rootParent}
          </p>

          <div className="flex flex-col gap-1">
            <NodeLabel
              label={treeActive ? ui.projectScheme.tree.treeNodeLabel : ui.structure.nodeKind}
            />
            {treeActive ? (
              <NodeTreeNodeSelect
                treeOptions={treeOptions}
                kinds={active}
                value={selectedTreeNode?.id ?? ''}
                onChange={(nextTreeNodeId) => {
                  const nextNode = treeOptions.find((n) => n.id === nextTreeNodeId);
                  setTreeNodeId(nextTreeNodeId);
                  if (nextNode) {
                    setKindId(nextNode.kindId);
                    setValues({ ...(nextNode.presetFields ?? {}) });
                  }
                  setErrors(new Set());
                  closeBatchOnRestrictedKind(nextNode?.kindId);
                }}
              />
            ) : (
              <>
                <NodeKindSelect
                  kinds={active}
                  value={kind?.id ?? ''}
                  canSetup={canSetup}
                  onChange={handleKindChange}
                  onSetup={() => {
                    onClose();
                    void navigate({
                      to: '/automation',
                      search: {
                        tab: 'processes',
                        type: undefined,
                        ptype: undefined,
                        ftype: kind?.id,
                      },
                    });
                  }}
                />
                {active.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{ui.structure.kindsEmpty}</p>
                ) : null}
              </>
            )}
          </div>

          {effectiveBatchOpen ? (
            <NodeBatchFields
              prefix={prefix}
              from={from}
              to={to}
              names={names}
              onPrefix={setPrefix}
              onFrom={setFrom}
              onTo={setTo}
            />
          ) : (
            <label className="flex min-w-0 flex-col gap-1">
              <NodeLabel label={ui.structure.nodeName} />
              <Input
                autoFocus
                value={name}
                maxLength={NODE_LIMITS.nameLength}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && submit()}
              />
            </label>
          )}

          {kind && form ? (
            <NodeCreateFields
              kind={kind}
              definitions={definitions.data ?? []}
              values={values}
              refs={refs}
              errors={errors}
              onChange={onChange}
            />
          ) : null}

          {/* Пакетное создание — режим окна (после полей), не поле. */}
          <button
            type="button"
            onClick={() => setBatchOpen((prev) => !prev)}
            aria-expanded={effectiveBatchOpen}
            disabled={codeRequired}
            title={codeRequired ? ui.structure.batchBlocked : undefined}
            className="-ml-2 flex h-8 items-center gap-1.5 self-start rounded-lg px-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
          >
            <ChevronDown
              className={cn('size-3.5 transition-transform', effectiveBatchOpen && 'rotate-180')}
              strokeWidth={1.75}
            />
            {ui.structure.createNodesBatch}
          </button>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {ui.common.cancel}
          </Button>
          <Button disabled={pending || !canSubmit} onClick={submit}>
            {ui.common.create}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
