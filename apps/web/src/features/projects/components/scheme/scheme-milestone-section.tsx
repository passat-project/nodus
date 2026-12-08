import { Zap } from 'lucide-react';
import type { ProjectSchemeDocument, WorkflowDocument } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Switch } from '@nodus/ui/components/switch';

import { schemeEdgeLabel } from './scheme-graph-helpers.js';

/**
 * Секция «Веха» внутри панели перехода проекта (`TransitionPanel`, ADR-0065 п. 8, #38 п. 12).
 * Позволяет включить автоматическое применение перехода при выполнении всех сведённых связей
 * работ и перейти по клику к любой из сведённых связей на холсте.
 */
export function SchemeMilestoneSection({
  transitionId,
  scheme,
  workflow,
  readOnly,
  canToggleAuto,
  onToggleAuto,
  onSelectEdge,
}: {
  transitionId: string;
  scheme: ProjectSchemeDocument;
  workflow: WorkflowDocument | null;
  readOnly: boolean;
  canToggleAuto: boolean;
  onToggleAuto: (autoApply: boolean) => void;
  onSelectEdge: (edgeId: string) => void;
}) {
  const s = ui.projectScheme.scheme;
  const milestone = scheme.milestones.find((m) => m.transitionId === transitionId) ?? null;
  const incomingEdges = scheme.edges.filter(
    (e) => e.target.kind === 'project_transition' && e.target.transitionId === transitionId,
  );
  const cardById = new Map(scheme.cards.map((c) => [c.id, c] as const));

  return (
    <div className="flex flex-col gap-2.5 border-t border-border pt-3">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Zap className="size-3.5 text-primary" strokeWidth={1.75} aria-hidden />
        <span>{s.milestoneLabel}</span>
      </div>

      <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
        <span className="text-sm text-foreground">{s.milestoneAutoApply}</span>
        <Switch
          checked={Boolean(milestone?.autoApply)}
          disabled={readOnly || !canToggleAuto}
          aria-label={s.milestoneAutoApply}
          onCheckedChange={onToggleAuto}
        />
      </label>

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          {s.milestoneEdgesHeading} ({incomingEdges.length})
        </span>
        {incomingEdges.length === 0 ? (
          <p className="text-xs text-muted-foreground">{s.milestoneNoEdges}</p>
        ) : (
          <div className="flex flex-col gap-1">
            {incomingEdges.map((edge) => {
              const sourceName =
                edge.source.kind === 'card'
                  ? (cardById.get(edge.source.cardId)?.name ?? edge.source.cardId)
                  : schemeEdgeLabel(edge, workflow);
              return (
                <button
                  key={edge.id}
                  type="button"
                  onClick={() => onSelectEdge(edge.id)}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent/50"
                >
                  <span className="min-w-0 truncate font-medium text-foreground">{sourceName}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {schemeEdgeLabel(edge, workflow)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
