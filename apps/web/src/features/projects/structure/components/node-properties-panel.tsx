import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CustomFieldDefinition,
  CustomFieldRef,
  CustomFieldValue,
  NodeKind,
  ProjectNode,
  ProjectNodeSummaryItem,
} from '@nodus/contracts';
import { effectiveNodeForm, missingNodeFields, ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import { useFrameReady } from '../../../../shared/ui/use-frame-ready.js';
import { usePaneWidth } from '../../../../shared/ui/use-pane-width.js';
import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import {
  DRAWER_WIDTH_TRANSITION,
  usePresenceValue,
} from '../../../../shared/ui/panel/drawer-motion.js';
import { useNodePanelEscape } from '../lib/use-node-panel-escape.js';
import { CommitInput } from '../../../../shared/ui/panel/commit-field.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { useFolderActions } from '../api/folder-actions-api.js';
import { useUpdateNode } from '../api/structure-api.js';
import { useFolderActionRunner } from './folder-action-runner.js';
import { FolderPanelActions } from './folder-row-action-split.js';
import { NodeDescriptionField } from './node-description-field.js';
import { NodeKindChangeStep } from './node-kind-change-step.js';
import { NodePanelFields } from './node-form-fields.js';
import {
  FolderChatPanelButton,
  NodeIndicatorsSection,
  NodePropertiesHeader,
  NodePropertiesResizeHandle,
} from './structure-row-actions.js';

/**
 * Правая панель «Свойства папки» (#556, В5, §4c): вталкивающая колонка
 * «Структуры» (обёртка монтирована всегда, ширина 240 мс `DRAWER_WIDTH_TRANSITION`). Название, вид
 * и атрибуты формы с правкой на месте — код папки слотом «Код» (ревизия
 * #631), оптимистично. Смена вида:
 * недостающие обязательные нового вида собираются встроенным шагом «Для
 * вида «Комплект» заполните: …» и уходят ОДНИМ PATCH (Р6). Неруководству —
 * только просмотр. Пока панель открыта, клик по другой папке переключает её;
 * Esc закрывает.
 */
export function NodePropertiesPanel({
  projectId,
  node,
  kinds,
  allowedKinds,
  definitions,
  refs,
  canEdit,
  chatSummary,
  canOpenChat = false,
  onOpenChat,
  onClose,
  onOpenTask,
}: {
  projectId: string;
  node: ProjectNode | null;
  kinds: NodeKind[];
  allowedKinds?: NodeKind[];
  definitions: readonly CustomFieldDefinition[];
  refs: readonly CustomFieldRef[];
  canEdit: boolean;
  /** Сводка чата выбранной папки (сообщения и непрочитанные, #2068). */
  chatSummary?: ProjectNodeSummaryItem;
  /** Доступен ли текущему пользователю чат папки (участник проекта, #2068). */
  canOpenChat?: boolean;
  /** Открыть чат папки в Мессенджере поверх карточки проекта (#2068). */
  onOpenChat?: (node: ProjectNode) => void;
  onClose: () => void;
  onOpenTask?: (taskId: string) => void;
}) {
  const isMobile = useIsMobile();
  const ready = useFrameReady();
  const paneRef = useRef<HTMLDivElement>(null);
  // Ширина правой панели свойств с перегородкой и памятью localStorage (канон `usePaneWidth`, #2068).
  const { width, onDividerDown, dragging } = usePaneWidth({
    storeKey: 'nodus-node-props-w-v1',
    defaultW: 340,
    minW: 300,
    maxW: 640,
    paneRef,
    edge: 'left',
  });
  // Удерживаем папку на время схлопывания ширины — панель уезжает с
  // содержимым, а не пустой рамкой (#1266).
  const shownNode = usePresenceValue(node);
  const update = useUpdateNode(projectId);
  const [pendingKindId, setPendingKindId] = useState<string | null>(null);
  const [editingDescription, setEditingDescription] = useState(false);
  const [descCancelSignal, setDescCancelSignal] = useState(0);
  // Смена выбранной папки сбрасывает незавершённый шаг смены вида.
  useEffect(() => setPendingKindId(null), [node?.id]);

  useNodePanelEscape({
    enabled: node !== null,
    pendingKind: pendingKindId !== null,
    editingDescription,
    onClose,
    resetKind: () => setPendingKindId(null),
    resetDescription: () => setDescCancelSignal((n) => n + 1),
  });

  const kind = shownNode ? kinds.find((entry) => entry.id === shownNode.kindId) : undefined;
  const targetKind = pendingKindId ? kinds.find((entry) => entry.id === pendingKindId) : undefined;
  const indicators = kind?.indicators ?? [];
  const hasFieldIndicators = indicators.some(
    (ind) => ind.kind === 'pointer' && ind.source.extract.kind === 'field',
  );
  const { data: taskFieldDefs = [] } = useCustomFieldDefinitions('task', hasFieldIndicators);
  const { data: regFieldDefs = [] } = useCustomFieldDefinitions('registry', hasFieldIndicators);
  const indicatorFieldById = useMemo(
    () => new Map([...definitions, ...taskFieldDefs, ...regFieldDefs].map((d) => [d.id, d])),
    [definitions, taskFieldDefs, regFieldDefs],
  );
  const hasActions = (kind?.actions?.length ?? 0) > 0;
  const folderActions = useFolderActions(projectId, shownNode?.id, Boolean(node && hasActions));
  const actionRunner = useFolderActionRunner({ projectId, definitions, refs, canEdit });

  function patchValue(fieldId: string, value: CustomFieldValue | null, picked?: CustomFieldRef[]) {
    if (!node) return;
    update.mutate({
      nodeId: node.id,
      customFields: { [fieldId]: value },
      ...(picked ? { refs: picked } : {}),
    });
  }

  function chooseKind(nextId: string) {
    if (!node || nextId === node.kindId) return;
    const next = kinds.find((entry) => entry.id === nextId);
    if (!next) return;
    const form = effectiveNodeForm(next, definitions);
    const missing = missingNodeFields(form, { customFields: node.customFields });
    if (missing.length === 0) update.mutate({ nodeId: node.id, kindId: next.id });
    else setPendingKindId(next.id);
  }

  const desktopOpen = !isMobile && node !== null && ready;

  return (
    <div
      ref={paneRef}
      data-no-swipe=""
      aria-hidden={node === null}
      inert={node === null}
      style={isMobile ? undefined : { width: desktopOpen ? width : 0 }}
      className={cn(
        isMobile
          ? node
            ? 'absolute inset-0 z-30 h-full w-full'
            : 'hidden'
          : cn('relative h-full shrink-0 overflow-hidden', !dragging && DRAWER_WIDTH_TRANSITION),
      )}
    >
      {desktopOpen ? <NodePropertiesResizeHandle onPointerDown={onDividerDown} /> : null}
      <aside
        style={isMobile ? undefined : { width: dragging ? '100%' : width }}
        className={cn(
          'flex h-full flex-col bg-card',
          isMobile ? 'w-full' : 'border-l border-border',
        )}
      >
        <NodePropertiesHeader
          shownNode={shownNode}
          kind={kind}
          isMobile={isMobile}
          onClose={onClose}
        />

        {shownNode ? (
          <div
            className={cn(
              'flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto p-4 *:min-w-0',
              isMobile && 'pb-[max(env(safe-area-inset-bottom,0px),1rem)]',
            )}
          >
            {/* Метки полей — той же ступенью, что в панели вида папки
                (13px muted, не капсом): капс остаётся заголовку раздела
                «Атрибуты» ниже. */}
            <PanelField label={ui.structure.nodeName}>
              <CommitInput
                value={shownNode.name}
                required
                disabled={!canEdit}
                aria-label={ui.structure.nodeName}
                onCommit={(name) => update.mutate({ nodeId: shownNode.id, name })}
                className="h-8 text-sm"
              />
            </PanelField>

            {kind ? (
              <PanelField label={ui.structure.nodeKind}>
                <Select
                  value={pendingKindId ?? shownNode.kindId}
                  disabled={!canEdit}
                  onValueChange={chooseKind}
                >
                  <SelectTrigger className="h-8 w-full text-sm" aria-label={ui.structure.nodeKind}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {(allowedKinds
                      ? [
                          ...allowedKinds,
                          ...(kind && !allowedKinds.some((entry) => entry.id === kind.id)
                            ? [kind]
                            : []),
                        ]
                      : kinds
                    )
                      .filter((entry) => entry.archivedAt === null || entry.id === shownNode.kindId)
                      .map((entry) => (
                        <SelectItem key={entry.id} value={entry.id}>
                          <NodeKindTile
                            icon={entry.icon}
                            color={entry.color}
                            className="size-5 rounded"
                          />
                          {entry.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </PanelField>
            ) : null}

            {targetKind ? (
              <NodeKindChangeStep
                kind={targetKind}
                definitions={definitions}
                node={shownNode}
                refs={refs}
                onCancel={() => setPendingKindId(null)}
                onApply={(body) => {
                  update.mutate(
                    { nodeId: shownNode.id, kindId: targetKind.id, ...body },
                    { onSuccess: () => setPendingKindId(null) },
                  );
                }}
              />
            ) : null}

            {/* Пока идёт шаг смены вида, блок «Атрибуты» СКРЫТ: он описывает
                ПРЕЖНИЙ вид («У этого вида нет атрибутов») и противоречил бы
                шагу, который спрашивает обязательные НОВОГО (замечание вкуса:
                два ответа на один вопрос в одной панели). */}
            {targetKind ? null : (
              <>
                {canOpenChat && onOpenChat ? (
                  <FolderChatPanelButton
                    chatSummary={chatSummary}
                    onClick={() => onOpenChat(shownNode)}
                  />
                ) : null}

                <NodeDescriptionField
                  nodeId={shownNode.id}
                  description={shownNode.description ?? ''}
                  canEdit={canEdit}
                  cancelSignal={descCancelSignal}
                  onEditingChange={setEditingDescription}
                  onSave={(description) => update.mutate({ nodeId: shownNode.id, description })}
                />

                <FolderPanelActions
                  actions={folderActions.data ?? []}
                  canEdit={canEdit}
                  disabled={actionRunner.isPending}
                  onRun={(action) => actionRunner.run(shownNode, action)}
                />

                <NodeIndicatorsSection
                  shownNode={shownNode}
                  indicators={indicators}
                  indicatorFieldById={indicatorFieldById}
                  onOpenTask={onOpenTask}
                />

                <section className="flex flex-col gap-1">
                  <NodeLabel label={ui.structure.propertiesAttributes} />
                  {kind ? (
                    <NodePanelFields
                      kind={kind}
                      definitions={definitions}
                      disabled={!canEdit}
                      values={shownNode.customFields}
                      refs={refs}
                      onChange={patchValue}
                      host={{ kind: 'node', id: shownNode.id, projectId }}
                      hostContext={{
                        parentId: shownNode.parentId,
                        projectId,
                        nodeId: shownNode.id,
                      }}
                      formulas={shownNode.customFieldFormulas}
                    />
                  ) : null}
                </section>
              </>
            )}
          </div>
        ) : null}
        {actionRunner.dialog}
      </aside>
    </div>
  );
}
