import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, X, Zap } from 'lucide-react';
import type {
  CustomFieldDefinition,
  CustomFieldRef,
  CustomFieldValue,
  NodeKind,
  ProjectNode,
} from '@nodus/contracts';
import { effectiveNodeForm, missingNodeFields, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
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
import { FolderIndicatorCell } from '../../../../shared/views/folder-indicator-cell.js';
import { useFolderActions } from '../api/folder-actions-api.js';
import { useUpdateNode } from '../api/structure-api.js';
import { useFolderActionRunner } from './folder-action-runner.js';
import { NodeKindChangeStep } from './node-kind-change-step.js';
import { NodePanelFields } from './node-form-fields.js';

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
  definitions,
  refs,
  canEdit,
  onClose,
  onOpenTask,
}: {
  projectId: string;
  node: ProjectNode | null;
  kinds: NodeKind[];
  definitions: readonly CustomFieldDefinition[];
  refs: readonly CustomFieldRef[];
  canEdit: boolean;
  onClose: () => void;
  onOpenTask?: (taskId: string) => void;
}) {
  const isMobile = useIsMobile();
  const ready = useFrameReady();
  // Удерживаем папку на время схлопывания ширины — панель уезжает с
  // содержимым, а не пустой рамкой (#1266).
  const shownNode = usePresenceValue(node);
  const update = useUpdateNode(projectId);
  const [pendingKindId, setPendingKindId] = useState<string | null>(null);
  // Смена выбранной папки сбрасывает незавершённый шаг смены вида.
  useEffect(() => setPendingKindId(null), [node?.id]);

  useNodePanelEscape({
    enabled: node !== null,
    pendingKind: pendingKindId !== null,
    onClose,
    resetKind: () => setPendingKindId(null),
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

  return (
    <div
      data-no-swipe=""
      aria-hidden={node === null}
      inert={node === null}
      className={cn(
        isMobile
          ? node
            ? 'absolute inset-0 z-30 h-full w-full'
            : 'hidden'
          : cn(
              'h-full shrink-0 overflow-hidden',
              DRAWER_WIDTH_TRANSITION,
              node && ready ? 'w-80' : 'w-0',
            ),
      )}
    >
      <aside
        className={cn(
          'flex h-full flex-col bg-card',
          isMobile ? 'w-full' : 'w-80 border-l border-border',
        )}
      >
        <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3">
          {isMobile ? (
            <Button
              variant="ghost"
              size="icon"
              className="-ml-1 size-11 shrink-0 text-muted-foreground"
              aria-label={ui.common.close}
              onClick={onClose}
            >
              <ArrowLeft className="size-5" />
            </Button>
          ) : null}
          {kind ? <NodeKindTile icon={kind.icon} color={kind.color} /> : null}
          <span className="min-w-0 flex-1 truncate text-sm font-medium">
            {shownNode?.displayTitle ?? shownNode?.name ?? ui.structure.propertiesEmpty}
          </span>
          {/* Код в шапке — только когда он ДОБАВЛЯЕТ информацию: у папки
              «ОВ1.1» с кодом «ОВ1.1» он дублировал название (замечание
              владельца). Правится ниже — слотом атрибута «Код». */}
          {shownNode?.code && shownNode.code !== shownNode.name ? (
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              {shownNode.code}
            </span>
          ) : null}
          {!isMobile ? (
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0 text-muted-foreground"
              aria-label={ui.common.close}
              onClick={onClose}
            >
              <X className="size-4" />
            </Button>
          ) : null}
        </div>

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
                    {kinds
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
                {(folderActions.data?.length ?? 0) > 0 ? (
                  <section className="flex flex-col gap-2">
                    <NodeLabel label={ui.nodeKinds.actions.sectionTitle} />
                    <div className="flex flex-wrap gap-1.5">
                      {folderActions.data!.map((action) => (
                        <Button
                          key={action.id}
                          size="sm"
                          variant="secondary"
                          disabled={actionRunner.isPending}
                          onClick={() => actionRunner.run(shownNode, action)}
                        >
                          <Zap className="size-3.5" />
                          {action.name}
                        </Button>
                      ))}
                    </div>
                  </section>
                ) : null}

                {indicators.length > 0 ? (
                  <section className="flex flex-col gap-2">
                    <NodeLabel label={ui.nodeKinds.indicators.sectionTitle} />
                    <div className="flex flex-col gap-2">
                      {indicators.map((ind) => (
                        <div
                          key={ind.id}
                          className="flex flex-col gap-1 rounded-lg border border-border/70 bg-background/60 px-2.5 py-2"
                        >
                          <span className="text-xs text-muted-foreground">{ind.name}</span>
                          <FolderIndicatorCell
                            value={shownNode.indicatorValues?.[ind.id]}
                            def={ind}
                            fieldDef={
                              ind.kind === 'pointer' && ind.source.extract.kind === 'field'
                                ? indicatorFieldById.get(ind.source.extract.fieldId)
                                : undefined
                            }
                            variant="panel"
                            onOpenTask={onOpenTask}
                          />
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}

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
