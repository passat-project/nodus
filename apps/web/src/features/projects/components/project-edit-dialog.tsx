import { useState } from 'react';
import type {
  CounterpartyRef,
  CustomFieldRef,
  CustomFieldValue,
  CustomFieldValues,
  ProjectDetail,
  ProjectType,
  ProjectVisibility,
} from '@nodus/contracts';
import {
  errorMessages,
  ErrorCode,
  effectiveProjectTypeForm,
  missingProjectFields,
  SYSTEM_FIELD_IDS,
  ui,
  updateProjectBodySchema,
  formSlots,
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

import { ApiError } from '../../../shared/api-client.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { RichTextEditor } from '../../../shared/rich-text/rich-text-editor.js';
import { useProjectTypes } from '../../../shared/api/projects-list.js';
import { definitionsForTarget } from '../../../shared/custom-fields/module-target.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { useUpdateProject } from '../api/project-mutations.js';
import { useProjectSecretPreview } from '../api/projects-api.js';
import {
  counterpartyRefOf,
  mergeFieldRefs,
  PeopleMultiField,
  PortfolioField,
  ProjectDeadlineField,
  VisibilityField,
} from './project-form-fields.js';
import { ProjectFormGrid, PROJECT_SYSTEM_LABELS } from './project-form-grid.js';
import { ProjectMakeOpenDialog, ProjectMakeSecretDialog } from './project-secret-preview.js';

/**
 * «Поля проекта»: правка системных полей руководством (руководитель,
 * помощники, project.manage). Атрибуты — слотами формы типа проекта
 * (Р10 #631: шифр и заказчик среди них, значения едут в customFields),
 * обязательные слоты блокируют «Сохранить». Передача руководства и статусы
 * — отдельные действия карточки; смена видимости на закрытый доступна
 * руководителю и `project.manage` (`project.access.canMakeSecret`, #1794).
 */
export function ProjectEditDialog({
  project,
  onClose,
}: {
  project: ProjectDetail;
  onClose: () => void;
}) {
  const update = useUpdateProject(project.id);
  const isMobile = useIsMobile();
  // Форма типа проекта: ссылка карточки — только id, слоты берём из
  // справочника (вместе с архивными — тип могли убрать после создания).
  const types = useProjectTypes(true);
  const type: ProjectType | null =
    types.data?.find((entry) => entry.id === project.type?.id) ?? null;
  const definitions = useCustomFieldDefinitions('project');
  const boundDefinitions = definitionsForTarget(definitions.data, 'project', project.type?.id);
  const form = type
    ? effectiveProjectTypeForm(type, boundDefinitions)
    : effectiveProjectTypeForm({}, boundDefinitions);
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [portfolioId, setPortfolioId] = useState(project.portfolio?.id ?? null);
  const [values, setValues] = useState<CustomFieldValues>({ ...project.customFields });
  const [refs, setRefs] = useState<CustomFieldRef[]>([...project.customFieldRefs]);
  const [client, setClient] = useState<CounterpartyRef | null>(project.client);
  const [assistantIds, setAssistantIds] = useState<string[]>(
    project.assistants.map((assistant) => assistant.id),
  );
  const [visibility, setVisibility] = useState<ProjectVisibility>(project.visibility);
  // Перевод видимости (#541, #1794): отдельное окно подтверждения поверх
  // «Полей проекта» при нажатии «Сохранить» — и для open→secret, и для secret→open.
  const [confirmSecretOpen, setConfirmSecretOpen] = useState(false);
  const [confirmOpenDialog, setConfirmOpenDialog] = useState(false);
  const needsSecretConfirm = project.visibility === 'open' && visibility === 'secret';
  const needsOpenConfirm = project.visibility === 'secret' && visibility === 'open';
  const secretPreview = useProjectSecretPreview(project.id, confirmSecretOpen);
  const [endDate, setEndDate] = useState<string | null>(project.endDate);
  const [error, setError] = useState<string | null>(null);
  // Попытка отправки: обязательные слоты показывают ошибку у поля (§4c).
  const [attempted, setAttempted] = useState(false);

  const canMakeSecret = project.access.canMakeSecret || project.visibility === 'secret';
  const missing = missingProjectFields(form, { customFields: values });
  const canSubmit = name.trim().length > 0 && !update.isPending;

  function onField(fieldId: string, value: CustomFieldValue | null, picked?: CustomFieldRef[]) {
    setValues((prev) => {
      const next = { ...prev };
      if (value === null) delete next[fieldId];
      else next[fieldId] = value;
      return next;
    });
    if (picked?.length) setRefs((prev) => mergeFieldRefs(prev, picked));
    if (fieldId === SYSTEM_FIELD_IDS.projectClient) setClient(counterpartyRefOf(picked?.[0]));
  }

  /** Собирает валидированный патч полей и отправляет сохранение на сервер. */
  function commitSave() {
    setError(null);
    // Патч значений — только изменившиеся ключи (null очищает): нетронутое
    // не едет, скрытые слоты формы типа не трогаются.
    const customFields: Record<string, CustomFieldValue | null> = {};
    for (const fieldId of new Set([...Object.keys(values), ...Object.keys(project.customFields)])) {
      const next = values[fieldId];
      if (next !== project.customFields[fieldId]) customFields[fieldId] = next ?? null;
    }
    const parsed = updateProjectBodySchema.safeParse({
      name: name.trim(),
      description: description.trim() || null,
      portfolioId,
      assistantIds,
      visibility,
      endDate,
      ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
    });
    if (!parsed.success) {
      setConfirmSecretOpen(false);
      setConfirmOpenDialog(false);
      setError(errorMessages[ErrorCode.VALIDATION_FAILED]);
      return;
    }
    // Заказчик виден строке журнала: ссылку обновляем, только если поле
    // вообще есть в форме типа (нет — не трогаем витрину).
    const clientShown = formSlots(form).some(
      (slot) => slot.fieldId === SYSTEM_FIELD_IDS.projectClient && slot.state !== 'hidden',
    );
    update.mutate(
      { body: parsed.data, client: clientShown ? client : undefined },
      {
        onSuccess: () => {
          setConfirmSecretOpen(false);
          setConfirmOpenDialog(false);
          onClose();
        },
        onError: (failure) => {
          setConfirmSecretOpen(false);
          setConfirmOpenDialog(false);
          setError(
            failure instanceof ApiError
              ? (errorMessages[failure.code as ErrorCode] ?? ui.common.saveError)
              : ui.common.saveError,
          );
        },
      },
    );
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    setAttempted(true);
    if (missing.length > 0) return;
    if (needsSecretConfirm) {
      setConfirmSecretOpen(true);
      return;
    }
    if (needsOpenConfirm) {
      setConfirmOpenDialog(true);
      return;
    }
    commitSave();
  }

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => !open && !confirmSecretOpen && !confirmOpenDialog && onClose()}
      >
        <DialogContent
          className="max-w-2xl gap-0 p-0 sm:max-w-2xl"
          aria-describedby={undefined}
          showCloseButton={false}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader className="px-5 pt-4 pb-0">
            <DialogTitle className="text-base font-semibold">{ui.projects.editTitle}</DialogTitle>
          </DialogHeader>
          <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col md:max-h-[80vh]">
            <div
              data-mobile-form-body=""
              className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4"
            >
              <Input
                autoFocus={!isMobile}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={ui.projects.fieldName}
                aria-label={ui.projects.fieldName}
                className="h-8 shrink-0"
              />

              {/* Окно проекта — на общей сетке (#496): атрибуты типа, системные
                строки и оформление в порядке редактора окна. Руководитель
                меняется отдельным действием карточки — здесь не показывается. */}
              <ProjectFormGrid
                type={type}
                definitions={boundDefinitions}
                values={values}
                refs={refs}
                errors={attempted ? new Set(missing) : undefined}
                onChange={onField}
                systemLabel={(key) => PROJECT_SYSTEM_LABELS[key]}
                renderSystem={(key) => {
                  switch (key) {
                    case 'assistants':
                      return (
                        <PeopleMultiField
                          value={assistantIds}
                          label={ui.projects.assistants}
                          excludeIds={project.manager ? [project.manager.id] : []}
                          onChange={setAssistantIds}
                        />
                      );
                    case 'observers':
                      return null;
                    case 'portfolio':
                      return (
                        <PortfolioField
                          value={portfolioId}
                          label={ui.projects.filterPortfolio}
                          onChange={setPortfolioId}
                        />
                      );
                    case 'visibility':
                      return (
                        <VisibilityField
                          value={visibility}
                          label={ui.projects.fieldVisibility}
                          canMakeSecret={canMakeSecret}
                          onChange={setVisibility}
                        />
                      );
                    case 'endDate':
                      return <ProjectDeadlineField value={endDate} onChange={setEndDate} />;
                    case 'description':
                      return (
                        <RichTextEditor
                          value={description}
                          onChange={setDescription}
                          placeholder={ui.projects.fieldDescription}
                          ariaLabel={ui.projects.fieldDescription}
                          maxLength={2000}
                          minHeightClass="min-h-24"
                        />
                      );
                    default:
                      return null;
                  }
                }}
              />

              {error ? (
                <p role="alert" className="text-sm text-danger">
                  {error}
                </p>
              ) : null}
            </div>
            <DialogFooter className="shrink-0 flex-row items-center justify-end gap-2 px-5 pt-2 pb-4">
              <Button type="button" variant="ghost" onClick={onClose}>
                {ui.common.cancel}
              </Button>
              <Button type="submit" disabled={!canSubmit}>
                {ui.common.save}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ProjectMakeSecretDialog
        open={confirmSecretOpen}
        preview={secretPreview.data}
        loading={secretPreview.isPending}
        error={secretPreview.isError}
        submitting={update.isPending}
        onCancel={() => setConfirmSecretOpen(false)}
        onConfirm={commitSave}
      />
      <ProjectMakeOpenDialog
        open={confirmOpenDialog}
        projectName={project.name}
        submitting={update.isPending}
        onCancel={() => setConfirmOpenDialog(false)}
        onConfirm={commitSave}
      />
    </>
  );
}
