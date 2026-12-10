import { useState, type ReactNode } from 'react';
import type {
  CreateProjectBody,
  CustomFieldValues,
  ProjectCompositionInput,
  ProjectSystemKey,
  ProjectType,
  ProjectTypeForm,
  ProjectVisibility,
} from '@nodus/contracts';
import { createProjectBodySchema, ErrorCode, errorMessages, formSlots, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter } from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { ApiError } from '../../../shared/api-client.js';
import { compositionErrorText } from '../../../shared/api/error-toast.js';
import {
  isNumberConfirmCancelled,
  numberingErrorText,
} from '../../../shared/custom-fields/number-confirm.js';
import { RichTextEditor } from '../../../shared/rich-text/rich-text-editor.js';
import {
  ManagerField,
  PeopleMultiField,
  PortfolioField,
  ProjectDeadlineField,
  VisibilityField,
} from './project-form-fields.js';

/** Форматирует ошибку создания проекта (номера, лимиты/папки состава, стандартный код). */
export function formatProjectCreateError(failure: unknown): string | null {
  if (isNumberConfirmCancelled(failure)) return null;
  return (
    numberingErrorText(failure) ??
    compositionErrorText(failure) ??
    (failure instanceof ApiError
      ? (errorMessages[failure.code as ErrorCode] ?? ui.common.saveError)
      : ui.common.saveError)
  );
}

/** Собирает и валидирует тело запроса создания проекта из состояния формы (#468). */
export function parseProjectCreateBody(input: {
  form: ProjectTypeForm;
  name: string;
  description: string;
  typeId: string;
  portfolioId: string | null;
  managerId: string;
  assistantIds: string[];
  observerIds: string[];
  visibility: ProjectVisibility;
  endDate: string | null;
  values: CustomFieldValues;
  hasComposition: boolean;
  composition: ProjectCompositionInput | null;
}): CreateProjectBody | null {
  const formIds = new Set(formSlots(input.form).map((slot) => slot.fieldId));
  const customFields = Object.fromEntries(
    Object.entries(input.values).filter(([fieldId]) => formIds.has(fieldId)),
  );
  const parsed = createProjectBodySchema.safeParse({
    name: input.name.trim(),
    description: input.description.trim() || undefined,
    typeId: input.typeId,
    portfolioId: input.portfolioId,
    managerId: input.managerId || undefined,
    assistantIds: input.assistantIds,
    observers: input.observerIds,
    visibility: input.visibility,
    endDate: input.endDate,
    ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
    ...(input.hasComposition &&
    input.composition &&
    (input.composition.folders.length > 0 || (input.composition.workOverrides?.length ?? 0) > 0)
      ? { composition: input.composition }
      : {}),
  });
  return parsed.success ? parsed.data : null;
}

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
    <>
      {/* Высота h-8 и shrink-0 выравнивают системное «Название» с остальными полями формы
          и не дают flex-контейнеру сжимать поле при появлении вертикального скролла. */}
      <Input
        autoFocus={!isMobile}
        value={name}
        onChange={(event) => onNameChange(event.target.value)}
        placeholder={ui.projects.fieldName}
        aria-label={ui.projects.fieldName}
        className="h-8 shrink-0"
      />
      <div className="flex shrink-0 flex-col gap-1">
        <NodeLabel label={ui.projects.fieldType} />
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
      </div>
    </>
  );
}

/**
 * Нижняя панель кнопок окна создания проекта (#468, вердикт 10.12.2026):
 * максимум 2 кнопки стандартного размера — «Назад» (ghost без рамки в покое)
 * и главное действие («Далее» / «Создать»); закрытие — крестиком в шапке и Esc.
 */
export function ProjectCreateFooter({
  isMultiPage,
  safePageIndex,
  isLastPage,
  canSubmit,
  disableNext,
  onPrev,
  onNext,
}: {
  isMultiPage: boolean;
  safePageIndex: number;
  isLastPage: boolean;
  canSubmit: boolean;
  disableNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <DialogFooter className="shrink-0 flex-row items-center justify-end gap-2 px-5 pt-2 pb-4">
      {isMultiPage && safePageIndex > 0 ? (
        <Button type="button" variant="ghost" onClick={onPrev}>
          {ui.projectScheme.forms.stepPrev}
        </Button>
      ) : null}
      {isLastPage ? (
        <Button key="submit-project" type="submit" disabled={!canSubmit}>
          {ui.projects.createSubmit}
        </Button>
      ) : (
        <Button key="next-step" type="button" disabled={disableNext} onClick={onNext}>
          {ui.projectScheme.forms.stepNext}
        </Button>
      )}
    </DialogFooter>
  );
}
