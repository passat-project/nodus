import { useState } from 'react';
import type { WorkflowDraftDocument } from '@nodus/contracts';
import { START_BRANCH_LIMITS, ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { FilePenLine, Plus } from 'lucide-react';

import { PanelAction, SectionLink } from '../../../../../shared/ui/panel/panel-kit.js';
import { useRouteDocStore } from '../../../model/route-doc-store.js';
import { ReorderButtons } from './reorder-buttons.js';

const p = ui.automation.panel;

/**
 * Правая панель узла «Создание» (#1808 Р10): список условных веток старта в
 * порядке приоритета (`match_first`), добавление новой ветки к любому статусу
 * и быстрый переход к основной форме создания «По умолчанию».
 */
export function StartPanel({
  document: doc,
  readOnly,
  onOpenForm,
}: {
  document: WorkflowDraftDocument;
  readOnly: boolean;
  /** Переход во вкладку «Форма создания» (`null` — основная форма). */
  onOpenForm: (branchId?: string | null) => void;
}) {
  const store = useRouteDocStore.getState;
  const [addOpen, setAddOpen] = useState(false);
  const branches = doc.startBranches ?? [];
  const initialStage = doc.stages.find((stage) => stage.isInitial);
  const stageName = (id: string) => doc.stages.find((stage) => stage.id === id)?.name ?? '';
  const limitReached = branches.length >= START_BRANCH_LIMITS.maxBranches;

  return (
    <>
      <div className="flex min-w-0 flex-col gap-1.5">
        <NodeLabel label={p.startBranchesTitle} />
        <p className="text-xs break-words text-muted-foreground">{p.startBranchesHint}</p>

        {branches.length > 0 ? (
          <div className="flex min-w-0 flex-col pt-1">
            {branches.map((branch, index) => {
              const formLabel =
                branch.formMode === 'custom' ? p.startBranchFormCustom : p.startBranchFormShared;
              return (
                <SectionLink
                  key={branch.id}
                  title={branch.name.trim() || p.kindStartBranch}
                  summary={`→ ${stageName(branch.toStageId)} · ${formLabel}`}
                  onClick={() => store().select({ kind: 'start_branch', id: branch.id })}
                  actions={
                    !readOnly && branches.length > 1 ? (
                      <ReorderButtons
                        index={index}
                        count={branches.length}
                        onMove={(to) => store().moveStartBranch(branch.id, to)}
                      />
                    ) : undefined
                  }
                />
              );
            })}
          </div>
        ) : (
          <p className="py-2 text-sm text-muted-foreground">{p.startBranchesEmpty}</p>
        )}

        {!readOnly ? (
          <Popover open={addOpen} onOpenChange={setAddOpen}>
            <PopoverTrigger asChild>
              <PanelAction
                icon={Plus}
                disabled={limitReached || doc.stages.length === 0}
                title={limitReached ? p.startBranchLimit : undefined}
              >
                {p.startBranchAdd}
              </PanelAction>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="nokey max-h-64 w-64 overflow-y-auto rounded-xl p-1.5"
            >
              <p className="px-2 py-1 text-xs text-muted-foreground">{p.startBranchTargetStage}</p>
              {doc.stages.map((stage) => (
                <button
                  key={stage.id}
                  type="button"
                  onClick={() => {
                    setAddOpen(false);
                    store().addStartBranch(stage.id);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/60"
                >
                  <span className="min-w-0 flex-1 break-words">{stage.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {ui.automation.bands[stage.systemState]}
                  </span>
                </button>
              ))}
            </PopoverContent>
          </Popover>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-1 border-t border-border/60 pt-3">
        <SectionLink
          title={p.startBranchDefault}
          summary={initialStage ? `→ ${initialStage.name}` : p.startBranchOpenDefaultForm}
          onClick={() => onOpenForm(null)}
        />
        <PanelAction icon={FilePenLine} onClick={() => onOpenForm(null)}>
          {p.startBranchOpenDefaultForm}
        </PanelAction>
      </div>
    </>
  );
}
