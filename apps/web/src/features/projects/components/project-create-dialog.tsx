import { useCallback, useMemo, useState } from 'react';
import type {
  CounterpartyRef,
  CustomFieldRef,
  CustomFieldValue,
  CustomFieldValues,
  ProjectCompositionInput,
  ProjectType,
  ProjectVisibility,
} from '@nodus/contracts';
import {
  createProjectBodySchema,
  DEFAULT_PROJECT_TYPE_FORM,
  effectiveProjectTypeForm,
  ErrorCode,
  errorMessages,
  isProjectCompositionElement,
  missingProjectFields,
  splitFormPages,
  SYSTEM_FIELD_IDS,
  ui,
  formSlots,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';

import { ApiError } from '../../../shared/api-client.js';
import { useProjectTypes } from '../../../shared/api/projects-list.js';
import { definitionsForTarget } from '../../../shared/custom-fields/module-target.js';
import {
  isNumberConfirmCancelled,
  numberingErrorText,
} from '../../../shared/custom-fields/number-confirm.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import type { ProjectCreatePrefill } from '../../../shared/projects/project-create-store.js';
import { useCreateProject } from '../api/project-mutations.js';
import { counterpartyRefOf, mergeFieldRefs } from './project-form-fields.js';
import {
  ProjectCreateFirstPageFields,
  ProjectCreateFooter,
  renderProjectCreateSystemField,
} from './project-create-system-fields.js';
import {
  dialogWidthClass,
  FormStepperHeader,
  FormUnsavedCloseDialog,
} from '../../../shared/forms/form-stepper.js';
import { ProjectCompositionField } from './composition/project-composition-field.js';
import { PROJECT_SYSTEM_LABELS, ProjectFormGrid } from './project-form-grid.js';

/**
 * Окно «Новый проект» (Р14 #52): тип — ПЕРВЫМ после названия (вердикт
 * владельца 07.11.2026: как в задачах, набор полей зависит от типа),
 * атрибуты — слотами формы выбранного типа (Р10 #631: «Шифр» и «Заказчик»
 * стали обычными атрибутами, значения едут в customFields). Обязательные
 * слоты блокируют «Создать». Подсказок под полями нет — метки и контролы
 * стоят на одной линии. Окно заполняемое: клик мимо не закрывает, отмена —
 * кнопка или Esc.
 */
export function ProjectCreateDialog({
  prefill,
  onClose,
}: {
  prefill: ProjectCreatePrefill;
  onClose: () => void;
}) {
  const me = useAuthStore((s) => s.user);
  const isMobile = useIsMobile();
  const types = useProjectTypes();
  const create = useCreateProject();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [typeId, setTypeId] = useState(prefill.typeId ?? '');
  const [managerId, setManagerId] = useState(me?.id ?? '');
  const [assistantIds, setAssistantIds] = useState<string[]>([]);
  const [observerIds, setObserverIds] = useState<string[]>([]);
  const [portfolioId, setPortfolioId] = useState<string | null>(prefill.portfolioId ?? null);
  const [visibility, setVisibility] = useState<ProjectVisibility | null>(null);
  const [endDate, setEndDate] = useState<string | null>(null);
  const [values, setValues] = useState<CustomFieldValues>({});
  const [refs, setRefs] = useState<CustomFieldRef[]>([]);
  const [client, setClient] = useState<CounterpartyRef | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [composition, setComposition] = useState<ProjectCompositionInput | null>(null);
  const [closeConfirm, setCloseConfirm] = useState(false);

  const effectiveVisibility = visibility ?? 'open';
  const liveTypes = types.data ?? [];
  const selectedType: ProjectType | null = liveTypes.find((type) => type.id === typeId) ?? null;
  const definitions = useCustomFieldDefinitions('project');
  const boundDefinitions = definitionsForTarget(definitions.data, 'project', selectedType?.id);
  const form = selectedType
    ? effectiveProjectTypeForm(selectedType, boundDefinitions)
    : DEFAULT_PROJECT_TYPE_FORM;
  const pages = useMemo(
    () => splitFormPages(form.fields, ui.projectScheme.forms.defaultFirstPage),
    [form.fields],
  );
  const safePageIndex = Math.min(pageIndex, Math.max(0, pages.length - 1));
  const currentPage = pages[safePageIndex] ?? {
    id: 'page-0',
    title: ui.projectScheme.forms.defaultFirstPage,
    elements: form.fields,
  };
  const isMultiPage = pages.length > 1;
  const isLastPage = safePageIndex >= pages.length - 1;
  const hasComposition = form.fields.some(isProjectCompositionElement);
  const missing = missingProjectFields(form, { customFields: values });
  const currentPageMissing = useMemo(() => {
    const pageFieldIds = new Set(
      formSlots({ fields: currentPage.elements }).map((slot) => slot.fieldId),
    );
    return missing.filter((id) => pageFieldIds.has(id));
  }, [currentPage.elements, missing]);
  const isDirty =
    name.trim().length > 0 ||
    description.trim().length > 0 ||
    Object.keys(values).length > 0 ||
    (composition?.folders.length ?? 0) > 0;
  const canSubmit =
    name.trim().length > 0 && typeId.length > 0 && !create.isPending && liveTypes.length > 0;

  const handleCompositionChange = useCallback((next: ProjectCompositionInput) => {
    setComposition(next);
  }, []);

  /** Закрытие окна: при несохранённом вводе спрашиваем подтверждение (#468). */
  function requestClose() {
    if (isDirty && !create.isPending) {
      setCloseConfirm(true);
      return;
    }
    onClose();
  }

  /** Переход к следующей странице формы с проверкой обязательных полей текущей. */
  function goNextPage() {
    setAttempted(true);
    if (safePageIndex === 0 && (name.trim().length === 0 || typeId.length === 0)) return;
    if (currentPageMissing.length > 0) return;
    setAttempted(false);
    setPageIndex(Math.min(pages.length - 1, safePageIndex + 1));
  }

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

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!isLastPage) {
      goNextPage();
      return;
    }
    if (!canSubmit) return;
    setAttempted(true);
    if (missing.length > 0) return;
    setError(null);
    const formIds = new Set(formSlots(form).map((slot) => slot.fieldId));
    const customFields = Object.fromEntries(
      Object.entries(values).filter(([fieldId]) => formIds.has(fieldId)),
    );
    const parsed = createProjectBodySchema.safeParse({
      name: name.trim(),
      description: description.trim() || undefined,
      typeId,
      portfolioId,
      managerId: managerId || undefined,
      assistantIds,
      observers: observerIds,
      visibility: effectiveVisibility,
      endDate,
      ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
      ...(hasComposition && composition && composition.folders.length > 0 ? { composition } : {}),
    });
    if (!parsed.success) {
      setError(errorMessages[ErrorCode.VALIDATION_FAILED]);
      return;
    }
    // Заказчик виден строке журнала: ссылку передаём, только если поле есть
    // в форме типа (как диалог правки, #646) — иначе витрина получила бы
    // значение атрибута, которого у типа нет.
    const clientShown = formSlots(form).some(
      (slot) => slot.fieldId === SYSTEM_FIELD_IDS.projectClient && slot.state !== 'hidden',
    );
    create.mutate(
      { body: parsed.data, client: clientShown ? client : undefined },
      {
        onSuccess: onClose,
        // Номер (#630): «Вернуться и заполнить» — окно с введённым, без
        // ошибки; отказ выдачи — с причиной (нет портфеля и т.п.).
        onError: (failure) =>
          setError(
            isNumberConfirmCancelled(failure)
              ? null
              : (numberingErrorText(failure) ??
                  (failure instanceof ApiError
                    ? (errorMessages[failure.code as ErrorCode] ?? ui.common.saveError)
                    : ui.common.saveError)),
          ),
      },
    );
  }

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && requestClose()}>
        <DialogContent
          className={cn(dialogWidthClass(form.windowWidth, isMultiPage), 'gap-0 p-0')}
          aria-describedby={undefined}
          showCloseButton={false}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader className="px-5 pt-4 pb-3">
            <DialogTitle className="text-base font-semibold">{ui.projects.createTitle}</DialogTitle>
          </DialogHeader>
          <FormStepperHeader
            pages={pages}
            currentIndex={safePageIndex}
            onSelectPage={(idx) => {
              setAttempted(false);
              setPageIndex(idx);
            }}
          />
          <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col md:max-h-[80vh]">
            <div
              data-mobile-form-body=""
              className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4"
            >
              {safePageIndex === 0 ? (
                <ProjectCreateFirstPageFields
                  isMobile={isMobile}
                  name={name}
                  onNameChange={setName}
                  typeId={typeId}
                  onTypeChange={(nextId) => {
                    setTypeId(nextId);
                    setPageIndex(0);
                    setComposition(null);
                  }}
                  typesLoading={types.isLoading}
                  liveTypes={liveTypes}
                />
              ) : null}

              <ProjectFormGrid
                type={selectedType}
                elements={currentPage.elements}
                definitions={boundDefinitions}
                values={values}
                refs={refs}
                errors={attempted ? new Set(missing) : undefined}
                onChange={onField}
                systemLabel={(key) => PROJECT_SYSTEM_LABELS[key]}
                renderComposition={() => (
                  <ProjectCompositionField
                    folderTree={selectedType?.folderTree}
                    disabled={create.isPending}
                    onChange={handleCompositionChange}
                  />
                )}
                renderSystem={(key) =>
                  renderProjectCreateSystemField(key, {
                    managerId,
                    setManagerId,
                    assistantIds,
                    setAssistantIds,
                    observerIds,
                    setObserverIds,
                    portfolioId,
                    setPortfolioId,
                    effectiveVisibility,
                    setVisibility,
                    endDate,
                    setEndDate,
                    description,
                    setDescription,
                  })
                }
              />

              {error ? (
                <p role="alert" className="text-sm text-danger">
                  {error}
                </p>
              ) : null}
            </div>
            <ProjectCreateFooter
              isMultiPage={isMultiPage}
              safePageIndex={safePageIndex}
              isLastPage={isLastPage}
              canSubmit={canSubmit}
              disableNext={safePageIndex === 0 && (name.trim().length === 0 || typeId.length === 0)}
              onCancel={requestClose}
              onPrev={() => setPageIndex((prev) => Math.max(0, prev - 1))}
              onNext={goNextPage}
            />
          </form>
        </DialogContent>
      </Dialog>
      <FormUnsavedCloseDialog
        open={closeConfirm}
        onStay={() => setCloseConfirm(false)}
        onDiscard={() => {
          setCloseConfirm(false);
          onClose();
        }}
      />
    </>
  );
}
