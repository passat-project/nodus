import { lazy, Suspense, useState } from 'react';
import type { ProjectDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { CustomFieldsBlock } from '../../../shared/custom-fields/custom-fields-block.js';
import { CardDataColumn } from '../../../shared/ui/entity-card/card-data-column.js';
import { EntityFields } from '../../../shared/ui/entity-fields.js';
import { RichTextView } from '../../../shared/rich-text/rich-text-view.js';
import { useUpdateProjectCustomField } from '../api/project-member-mutations.js';
import { useProjectActions, useProjectTransitions } from '../api/project-transitions-api.js';
import { projectPassportDefs } from '../lib/project-passport.js';
import { ProjectRouteDialog } from './project-route-dialog.js';
import { useProjectActionRunner, useProjectTransitionRunner } from './project-transition-runner.js';

/** Редактор схемы проекта (@xyflow/react) грузится лениво при открытии диалога (#1431). */
const LazyProjectSchemeDialog = lazy(() =>
  import('./scheme/project-scheme-dialog.js').then((m) => ({ default: m.ProjectSchemeDialog })),
);

/**
 * Вкладка «О проекте» карточки проекта (вердикт владельца 10.11.2026, #735, #856):
 * обычная вкладка после «Задач», не статичная левая панель. Системное поле
 * «Статус» является единой точкой входа в окно маршрута (`ProjectRouteDialog`)
 * с переходами и действиями проекта — шапка карточки остаётся свободной под
 * полное название проекта без дублирования статуса.
 */
export function ProjectAboutPanel({ project }: { project: ProjectDetail }) {
  const openCard = useOpenCard();
  const updateField = useUpdateProjectCustomField(project.id);
  const [routeOpen, setRouteOpen] = useState(false);
  const [schemeOpen, setSchemeOpen] = useState(false);

  const active = project.archivedAt === null;
  const { data: transitions } = useProjectTransitions(project.id, active);
  const { data: actions } = useProjectActions(project.id, active);
  const transitionRunner = useProjectTransitionRunner(project);
  const actionRunner = useProjectActionRunner(project);

  const visibleTransitions = active ? (transitions ?? []) : [];
  const visibleActions = active ? (actions ?? []) : [];
  const hasRouteControls = visibleTransitions.length > 0 || visibleActions.length > 0;

  return (
    <>
      <CardDataColumn className="@container">
        <NodeLabel label={ui.projects.fieldDescription} />
        <div className="mt-1 text-foreground">
          {project.description ? (
            <RichTextView markdown={project.description} density="card" />
          ) : (
            <span className="text-sm text-muted-foreground">{ui.common.notSet}</span>
          )}
        </div>

        <EntityFields
          defs={projectPassportDefs(
            project,
            openCard,
            {
              onOpen: () => setRouteOpen(true),
              interactive: hasRouteControls,
            },
            project.type ? { onOpen: () => setSchemeOpen(true) } : undefined,
          )}
          storageKey="nodus-project-fields-v2"
        />

        <CustomFieldsBlock
          module="project"
          targetId={project.type?.id ?? undefined}
          values={project.customFields}
          refs={project.customFieldRefs}
          canEdit={project.access.canManage}
          onChange={(fieldId, value, refs) => updateField.mutate({ fieldId, value, refs })}
          host={{ kind: 'project', id: project.id }}
          formulas={project.customFieldFormulas}
        />
      </CardDataColumn>

      {routeOpen && project.workflowId ? (
        <ProjectRouteDialog
          open={routeOpen}
          onClose={() => setRouteOpen(false)}
          project={project}
          transitions={visibleTransitions}
          actions={visibleActions}
          runningId={transitionRunner.runningId}
          actionRunningId={actionRunner.runningId}
          onSelectTransition={transitionRunner.run}
          onSelectAction={actionRunner.run}
        />
      ) : null}

      {schemeOpen && project.type ? (
        <Suspense fallback={null}>
          <LazyProjectSchemeDialog
            projectId={project.id}
            open={schemeOpen}
            onClose={() => setSchemeOpen(false)}
          />
        </Suspense>
      ) : null}

      {transitionRunner.dialog}
      {actionRunner.dialog}
    </>
  );
}
