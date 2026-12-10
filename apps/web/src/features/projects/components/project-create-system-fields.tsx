import { useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import type { ProjectSystemKey, ProjectType, ProjectVisibility } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter } from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { FormFieldShell } from '../../../shared/forms/form-grid.js';
import { RichTextEditor } from '../../../shared/rich-text/rich-text-editor.js';
import {
  ManagerField,
  PeopleMultiField,
  PortfolioField,
  ProjectDeadlineField,
  VisibilityField,
} from './project-form-fields.js';

/** Состояние системных полей окна создания проекта (#468). */
export interface ProjectCreateSystemState {
  managerId: string;
  setManagerId: (id: string) => void;
  assistantIds: string[];
  setAssistantIds: (updater: string[] | ((prev: string[]) => string[])) => void;
  observerIds: string[];
  setObserverIds: (updater: string[] | ((prev: string[]) => string[])) => void;
  portfolioId: string | null;
  setPortfolioId: (id: string | null) => void;
  effectiveVisibility: ProjectVisibility;
  setVisibility: (v: ProjectVisibility) => void;
  endDate: string | null;
  setEndDate: (d: string | null) => void;
  description: string;
  setDescription: (text: string) => void;
}

/** Хук локального состояния системных полей диалога создания проекта. */
export function useProjectCreateSystemState(
  initialManagerId: string,
  initialPortfolioId: string | null,
): ProjectCreateSystemState {
  const [managerId, setManagerId] = useState(initialManagerId);
  const [assistantIds, setAssistantIds] = useState<string[]>([]);
  const [observerIds, setObserverIds] = useState<string[]>([]);
  const [portfolioId, setPortfolioId] = useState<string | null>(initialPortfolioId);
  const [visibility, setVisibility] = useState<ProjectVisibility | null>(null);
  const [endDate, setEndDate] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  return {
    managerId,
    setManagerId,
    assistantIds,
    setAssistantIds,
    observerIds,
    setObserverIds,
    portfolioId,
    setPortfolioId,
    effectiveVisibility: visibility ?? 'open',
    setVisibility,
    endDate,
    setEndDate,
    description,
    setDescription,
  };
}

/** Рендерит системную строку формы в окне создания проекта. */
export function renderProjectCreateSystemField(
  key: ProjectSystemKey,
  state: ProjectCreateSystemState,
): ReactNode | null {
  switch (key) {
    case 'manager':
      return (
        <ManagerField
          value={state.managerId}
          label={ui.projects.manager}
          onChange={(userId) => {
            state.setManagerId(userId);
            state.setAssistantIds((prev) => prev.filter((id) => id !== userId));
            state.setObserverIds((prev) => prev.filter((id) => id !== userId));
          }}
        />
      );
    case 'assistants':
      return (
        <PeopleMultiField
          value={state.assistantIds}
          label={ui.projects.assistants}
          excludeIds={[state.managerId, ...state.observerIds]}
          onChange={state.setAssistantIds}
        />
      );
    case 'observers':
      return (
        <PeopleMultiField
          value={state.observerIds}
          label={ui.projects.observers}
          excludeIds={[state.managerId, ...state.assistantIds]}
          onChange={state.setObserverIds}
        />
      );
    case 'portfolio':
      return (
        <PortfolioField
          value={state.portfolioId}
          label={ui.projects.filterPortfolio}
          onChange={state.setPortfolioId}
        />
      );
    case 'visibility':
      return (
        <VisibilityField
          value={state.effectiveVisibility}
          label={ui.projects.fieldVisibility}
          canMakeSecret
          onChange={state.setVisibility}
        />
      );
    case 'endDate':
      return <ProjectDeadlineField value={state.endDate} onChange={state.setEndDate} />;
    case 'description':
      return (
        <RichTextEditor
          value={state.description}
          onChange={state.setDescription}
          placeholder={ui.projects.fieldDescription}
          ariaLabel={ui.projects.fieldDescription}
          maxLength={2000}
          minHeightClass="min-h-24"
        />
      );
    default:
      return null;
  }
}

/** Поля «Название» и «Тип проекта» на первой странице окна создания (#468). */
export function ProjectCreateFirstPageFields({
  isMobile,
  name,
  onNameChange,
  typeId,
  onTypeChange,
  typesLoading,
  liveTypes,
}: {
  isMobile: boolean;
  name: string;
  onNameChange: (next: string) => void;
  typeId: string;
  onTypeChange: (nextId: string) => void;
  typesLoading: boolean;
  liveTypes: readonly ProjectType[];
}) {
  return (
    <div className="flex shrink-0 flex-col gap-3">
      {/* Явные звёздочки `*` и общая высота `h-8` выравнивают «Название» и «Тип» с остальными полями формы. */}
      <FormFieldShell label={ui.projects.fieldName} required>
        <Input
          autoFocus={!isMobile}
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder={ui.projects.fieldName}
          aria-label={ui.projects.fieldName}
          className="h-8 shrink-0"
        />
      </FormFieldShell>
      <FormFieldShell label={ui.projects.fieldType} required>
        {typesLoading ? (
          <Skeleton className="h-8 w-full" />
        ) : liveTypes.length === 0 ? (
          <span className="text-xs text-muted-foreground">{ui.projects.typesEmpty}</span>
        ) : (
          <Select value={typeId} onValueChange={onTypeChange}>
            <SelectTrigger className="h-8 w-full" aria-label={ui.projects.fieldType}>
              <SelectValue placeholder={ui.projects.typePlaceholder} />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              {liveTypes.map((type) => (
                <SelectItem key={type.id} value={type.id}>
                  {type.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </FormFieldShell>
    </div>
  );
}

/**
 * Нижняя панель кнопок окна создания проекта (#468, вердикт 10.12.2026):
 * слева — живая подсказка «Не хватает: …» при заблокированной кнопке;
 * справа — максимум 2 кнопки стандартного размера: «Назад» (ghost) и главное действие.
 */
export function ProjectCreateFooter({
  isMultiPage,
  safePageIndex,
  isLastPage,
  canSubmit,
  submitting,
  disableNext,
  missingHint,
  onPrev,
  onNext,
}: {
  isMultiPage: boolean;
  safePageIndex: number;
  isLastPage: boolean;
  canSubmit: boolean;
  submitting: boolean;
  disableNext: boolean;
  missingHint: string | null;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <DialogFooter className="shrink-0 flex-row items-center justify-end gap-2 px-5 pt-2 pb-4">
      {missingHint ? (
        <span
          id="project-create-missing"
          className="mr-auto min-w-0 truncate text-xs text-muted-foreground"
          title={missingHint}
        >
          {missingHint}
        </span>
      ) : null}
      {isMultiPage && safePageIndex > 0 ? (
        <Button type="button" variant="ghost" disabled={submitting} onClick={onPrev}>
          {ui.projectScheme.forms.stepPrev}
        </Button>
      ) : null}
      {isLastPage ? (
        <Button
          key="submit-project"
          type="submit"
          disabled={!canSubmit}
          aria-busy={submitting || undefined}
          aria-describedby={missingHint ? 'project-create-missing' : undefined}
        >
          {submitting ? <Loader2 className="size-4 animate-spin" strokeWidth={1.75} /> : null}
          {ui.projects.createSubmit}
        </Button>
      ) : (
        <Button
          key="next-step"
          type="button"
          disabled={disableNext}
          aria-describedby={missingHint ? 'project-create-missing' : undefined}
          onClick={onNext}
        >
          {ui.projectScheme.forms.stepNext}
        </Button>
      )}
    </DialogFooter>
  );
}
