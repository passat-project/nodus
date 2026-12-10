import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type {
  CounterpartyRef,
  CustomFieldRef,
  CustomFieldValue,
  CustomFieldValues,
  ProjectType,
} from '@nodus/contracts';
import {
  DEFAULT_PROJECT_TYPE_FORM,
  effectiveProjectTypeForm,
  ErrorCode,
  errorMessages,
  formSlots,
  SYSTEM_FIELD_IDS,
  ui,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';

import { useProjectTypes } from '../../../shared/api/projects-list.js';
import { definitionsForTarget } from '../../../shared/custom-fields/module-target.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import type { ProjectCreatePrefill } from '../../../shared/projects/project-create-store.js';
import {
  dialogWidthClass,
  FormStepperHeader,
  FormUnsavedCloseDialog,
} from '../../../shared/forms/form-stepper.js';
import { useCreateProject } from '../api/project-mutations.js';
import type { CompositionSelection } from './composition/composition-model.js';
import {
  computeProjectCreateBlockers,
  formatProjectCreateError,
  parseProjectCreateBody,
  useProjectCreatePages,
} from './project-create-pages.js';
import { useProjectCreateComposition } from './project-create-structure-renderers.js';
import {
  ProjectCreateFirstPageFields,
  ProjectCreateFooter,
  renderProjectCreateSystemField,
  useProjectCreateSystemState,
} from './project-create-system-fields.js';
import { counterpartyRefOf, mergeFieldRefs } from './project-form-fields.js';
import { PROJECT_SYSTEM_LABELS, ProjectFormGrid } from './project-form-grid.js';

/** Стабильный пустой список типов проектов до загрузки запроса. */
const EMPTY_PROJECT_TYPES: readonly ProjectType[] = [];

/**
 * Окно «Новый проект» (Р14 #52; #468): тип — первым после названия,
 * атрибуты, узлы дерева папок (`folder_node`), проверка дерева (`folder_tree_preview`)
 * и стартовые работы (`starter_works`) раскладываются по страницам конструктора формы.
 * Размер окна статичен на всех шагах; клик мимо не закрывает.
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
  const [typeId, setTypeId] = useState(prefill.typeId ?? '');
  const systemState = useProjectCreateSystemState(me?.id ?? '', prefill.portfolioId ?? null);
  const [values, setValues] = useState<CustomFieldValues>({});
  const [refs, setRefs] = useState<CustomFieldRef[]>([]);
  const [client, setClient] = useState<CounterpartyRef | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [compositionSelection, setCompositionSelection] = useState<CompositionSelection | null>(
    null,
  );
  const [closeConfirm, setCloseConfirm] = useState(false);

  const liveTypes = types.data ?? EMPTY_PROJECT_TYPES;
  const selectedType: ProjectType | null = liveTypes.find((type) => type.id === typeId) ?? null;
  const definitions = useCustomFieldDefinitions('project');
  // Мемоизируем определения и эффективную форму, чтобы не пересоздавать `effectiveSelection` и `preview` на каждый рендер.
  const boundDefinitions = useMemo(
    () => definitionsForTarget(definitions.data, 'project', selectedType?.id),
    [definitions.data, selectedType?.id],
  );
  const form = useMemo(
    () =>
      selectedType
        ? effectiveProjectTypeForm(selectedType, boundDefinitions)
        : DEFAULT_PROJECT_TYPE_FORM,
    [selectedType, boundDefinitions],
  );

  const { hasStarterWorksBlock, compState, hideEmptyStarterWorksPage, structureRenderers } =
    useProjectCreateComposition({
      selectedType,
      form,
      values,
      compositionSelection,
      onSelectionChange: setCompositionSelection,
      disabled: create.isPending,
    });
  const {
    pages,
    safePageIndex,
    currentPage,
    isMultiPage,
    isLastPage,
    hasStructure,
    missing,
    currentPageMissing,
    pageHasFolderNodes,
    pageHasStarterWorks,
  } = useProjectCreatePages(form, pageIndex, values, { hideEmptyStarterWorksPage });

  useEffect(() => {
    if (pageIndex > safePageIndex) setPageIndex(safePageIndex);
  }, [pageIndex, safePageIndex]);

  const anyWideType = liveTypes.some((type) => type.form?.windowWidth === 'wide');
  const stableWindowWidth =
    form.windowWidth === 'wide' || (!selectedType && anyWideType) ? 'wide' : form.windowWidth;
  const stableTallBody = isMultiPage || stableWindowWidth === 'wide';
  const isDirty = Boolean(
    name.trim() ||
    systemState.description.trim() ||
    Object.keys(values).length ||
    compositionSelection !== null,
  );
  const { disableNext, canSubmit, missingHint } = computeProjectCreateBlockers({
    safePageIndex,
    isLastPage,
    isPending: create.isPending,
    hasTypes: liveTypes.length > 0,
    name,
    typeId,
    missing,
    currentPageMissing,
    definitions: boundDefinitions,
    hasStructure,
    pageHasFolderNodes,
    missingFolderFields: compState.missingFolderFields,
    hasMissingOwnRowFields: compState.hasMissingOwnRowFields,
    hasStarterWorksBlock,
    pageHasStarterWorks,
    hasIncompleteStarterWorks: compState.hasIncompleteStarterWorks,
  });

  const requestClose = () => (isDirty && !create.isPending ? setCloseConfirm(true) : onClose());
  const goNextPage = () => {
    setAttempted(true);
    if (disableNext) return;
    setAttempted(false);
    setPageIndex(Math.min(pages.length - 1, safePageIndex + 1));
  };
  const onField = (fieldId: string, value: CustomFieldValue | null, picked?: CustomFieldRef[]) => {
    setValues((prev) => {
      const next = { ...prev };
      if (value === null) delete next[fieldId];
      else next[fieldId] = value;
      return next;
    });
    if (picked?.length) setRefs((prev) => mergeFieldRefs(prev, picked));
    if (fieldId === SYSTEM_FIELD_IDS.projectClient) setClient(counterpartyRefOf(picked?.[0]));
  };

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!isLastPage) return goNextPage();
    if (!canSubmit) return;
    setAttempted(true);
    if (missing.length > 0) return;
    setError(null);
    const body = parseProjectCreateBody({
      form,
      name,
      description: systemState.description,
      typeId,
      portfolioId: systemState.portfolioId,
      managerId: systemState.managerId,
      assistantIds: systemState.assistantIds,
      observerIds: systemState.observerIds,
      visibility: systemState.effectiveVisibility,
      endDate: systemState.endDate,
      values,
      hasComposition: hasStructure,
      composition: hasStructure ? compState.input : null,
    });
    if (!body) return setError(errorMessages[ErrorCode.VALIDATION_FAILED]);
    const clientShown = formSlots(form).some(
      (slot) => slot.fieldId === SYSTEM_FIELD_IDS.projectClient && slot.state !== 'hidden',
    );
    create.mutate(
      { body, client: clientShown ? client : undefined },
      { onSuccess: onClose, onError: (failure) => setError(formatProjectCreateError(failure)) },
    );
  }

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && requestClose()}>
        <DialogContent
          className={cn(dialogWidthClass(stableWindowWidth, stableTallBody), 'gap-0 p-0')}
          aria-describedby={undefined}
          showCloseButton={false}
          onInteractOutside={(event) => event.preventDefault()}
        >
          {/* Шапка окна: крестик закрытия стоит ровно на одной горизонтальной оси с заголовком (вердикт 10.12.2026). */}
          <DialogHeader className="flex flex-row items-center justify-between gap-2 px-5 pt-3.5 pb-3">
            <DialogTitle className="text-base leading-none font-semibold">
              {ui.projects.createTitle}
            </DialogTitle>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={ui.common.close}
              title={ui.common.close}
              onClick={requestClose}
              className="-mr-2 shrink-0 text-muted-foreground hover:text-foreground"
            >
              <X className="size-4" strokeWidth={1.75} />
            </Button>
          </DialogHeader>
          <FormStepperHeader
            pages={pages}
            currentIndex={safePageIndex}
            onSelectPage={(idx) => {
              setAttempted(false);
              setPageIndex(idx);
            }}
          />
          <form
            onSubmit={submit}
            className={cn(
              'flex min-h-0 flex-1 flex-col',
              stableTallBody ? 'md:h-[min(680px,80vh)]' : 'md:max-h-[80vh]',
            )}
          >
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
                    setCompositionSelection(null);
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
                renderSystem={(key) => renderProjectCreateSystemField(key, systemState)}
                {...structureRenderers}
              />
            </div>
            {error ? (
              <p role="alert" className="shrink-0 px-5 pt-2 text-sm text-danger">
                {error}
              </p>
            ) : null}
            <ProjectCreateFooter
              isMultiPage={isMultiPage}
              safePageIndex={safePageIndex}
              isLastPage={isLastPage}
              canSubmit={canSubmit}
              submitting={create.isPending}
              disableNext={disableNext}
              missingHint={missingHint}
              onPrev={() => setPageIndex(Math.max(0, safePageIndex - 1))}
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
