import { useMemo, useState } from 'react';
import type { CreationForm, FormWindowWidth, FormulaNode, ProcessType } from '@nodus/contracts';
import { effectiveCreationForm, isPreOpenBranchCondition, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import type { BuilderValue } from '../../../../shared/forms/builder/builder-model.js';
import {
  BuilderSheet,
  BuilderLead,
  builderLeadNote,
  FormTabLayout,
} from '../../../../shared/forms/builder/form-builder-body.js';
import { BuilderRail } from '../../../../shared/forms/builder/builder-side.js';
import { WindowWidthToggle } from '../../../../shared/forms/form-stepper.js';
import { PanelNote } from '../../../../shared/ui/panel/panel-kit.js';
import {
  creationFromBuilder,
  creationToBuilder,
  type CreationExtra,
} from '../../model/creation-builder.js';
import { useRouteDocStore } from '../../model/route-doc-store.js';
import { useCreationHost } from './creation-form-host.js';

const c = ui.automation.creation;
const v = ui.automation.creation.variants;

/**
 * Вкладка «Форма создания» типа задачи и письма (единая модель «Процессов»,
 * #857; варианты формы на ветках старта, #1808 Р10):
 * - при наличии веток старта у задачи над листом появляется переключатель
 *   `[ По умолчанию | Ветка 1 | … ]`;
 * - для ветки в режиме `shared` показывается карточка с выбором «Скопировать
 *   основную» / «Создать пустую форму» (заблокированы, если условие ветки
 *   зависит от полей заявки `self`);
 * - для ветки в режиме `custom` работает тот же `BuilderSheet` + `BuilderRail`,
 *   правки коммитятся в `startBranches[i].form`, а кнопка «Вернуть общую форму»
 *   возвращает ветку в `shared` после подтверждения.
 */
export function CreationFormTab({
  type,
  readOnly,
  focusKey,
  branchId,
  onSelectBranch,
}: {
  type: ProcessType;
  readOnly: boolean;
  /** Поле, чьи настройки открыть сразу (пришли из проблемы публикации). */
  focusKey: string | null;
  /** Управляемый выбор ветки старта (`null` — форма по умолчанию). */
  branchId?: string | null;
  onSelectBranch?: (branchId: string | null) => void;
}) {
  const doc = useRouteDocStore((s) => s.document);
  const [localBranchId, setLocalBranchId] = useState<string | null>(null);
  const [revertOpen, setRevertOpen] = useState(false);

  const selectedId = branchId !== undefined ? branchId : localBranchId;
  const selectBranch = onSelectBranch ?? setLocalBranchId;

  const branches = useMemo(
    () => (type.category === 'task' ? (doc.startBranches ?? []) : []),
    [type.category, doc.startBranches],
  );
  const activeBranch = useMemo(
    () => (selectedId ? (branches.find((b) => b.id === selectedId) ?? null) : null),
    [branches, selectedId],
  );
  const isCustomBranch = activeBranch !== null && activeBranch.formMode === 'custom';
  const isSharedBranch = activeBranch !== null && activeBranch.formMode === 'shared';

  // Определения уже отфильтрованы по модулю запросом (`?module=`).
  const { data: definitions } = useCustomFieldDefinitions(type.category);
  const scoped = useMemo(() => definitions ?? [], [definitions]);
  const defaultForm = useMemo(
    () => effectiveCreationForm(doc.creation, type.category),
    [doc.creation, type.category],
  );
  const form: CreationForm = useMemo(
    () => (isCustomBranch && activeBranch.form ? activeBranch.form : defaultForm),
    [isCustomBranch, activeBranch, defaultForm],
  );
  const value = useMemo(() => creationToBuilder(form), [form]);
  const hideTitle = form.hideTitle === true;
  const windowWidth: FormWindowWidth = form.windowWidth ?? 'normal';

  const commit = (
    next: BuilderValue<CreationExtra>,
    titleFormula: FormulaNode | null,
    nextHideTitle: boolean,
    nextWidth: FormWindowWidth = windowWidth,
  ) => {
    // `creationFromBuilder` собирает форму заново без формулы/скрытия названия —
    // возвращаем их в ТОЙ ЖЕ правке, иначе правка листа их стирала.
    const base = creationFromBuilder(form, next);
    const assembled: CreationForm = {
      ...base,
      ...(titleFormula ? { titleFormula } : {}),
      ...(nextHideTitle ? { hideTitle: true } : {}),
      ...(nextWidth === 'wide' ? { windowWidth: 'wide' } : {}),
    };
    if (isCustomBranch) {
      useRouteDocStore.getState().patchStartBranch(activeBranch.id, {
        formMode: 'custom',
        form: assembled,
      });
      return;
    }
    useRouteDocStore.getState().setCreationForm(assembled);
  };

  const host = useCreationHost(
    type,
    scoped,
    readOnly,
    form.titleFormula ?? null,
    (formula) => commit(value, formula, hideTitle),
    hideTitle,
    (nextHideTitle) => commit(value, form.titleFormula ?? null, nextHideTitle),
  );
  const wide = !isSharedBranch && windowWidth === 'wide';
  const branchPreOpen = activeBranch ? isPreOpenBranchCondition(activeBranch.condition) : true;
  const leadTitle = activeBranch
    ? `${host.title} · ${activeBranch.name.trim() || ui.automation.panel.kindStartBranch}`
    : host.title;

  /** Переключатель вариантов формы для маршрутов с ветками старта. */
  const variantSwitcher =
    branches.length > 0 ? (
      <div
        role="tablist"
        aria-label={ui.automation.panel.startBranchesTitle}
        className="flex min-w-0 flex-wrap items-center gap-1.5 pt-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeBranch === null}
          onClick={() => selectBranch(null)}
          className={cn(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm transition-colors',
            activeBranch === null
              ? 'border-border bg-accent font-medium text-foreground'
              : 'border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground',
          )}
        >
          {v.defaultTab}
        </button>
        {branches.map((branch) => {
          const active = activeBranch?.id === branch.id;
          return (
            <button
              key={branch.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => selectBranch(branch.id)}
              className={cn(
                'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm transition-colors',
                active
                  ? 'border-border bg-accent font-medium text-foreground'
                  : 'border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
            >
              {branch.formMode === 'custom' ? (
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary" />
              ) : null}
              <span>{branch.name.trim() || ui.automation.panel.kindStartBranch}</span>
            </button>
          );
        })}
      </div>
    ) : null;

  return (
    <>
      <FormTabLayout
        wide={wide}
        lead={
          <div className="flex min-w-0 flex-col gap-1.5">
            <BuilderLead
              title={leadTitle}
              note={builderLeadNote({ readOnly })}
              right={
                isSharedBranch ? undefined : (
                  <div className="flex items-center gap-2">
                    {isCustomBranch && !readOnly ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setRevertOpen(true)}
                      >
                        {v.revertToShared}
                      </Button>
                    ) : null}
                    <WindowWidthToggle
                      value={windowWidth}
                      disabled={readOnly}
                      onChange={(nextWidth) =>
                        commit(value, form.titleFormula ?? null, hideTitle, nextWidth)
                      }
                    />
                  </div>
                )
              }
            />
            {variantSwitcher}
          </div>
        }
        notice={
          activeBranch === null && doc.creation === null ? (
            <PanelNote title={c.defaultForm}>
              {type.category === 'letter' ? c.defaultLetterFormHint : c.defaultFormHint}
            </PanelNote>
          ) : null
        }
        rail={
          isSharedBranch || (readOnly && !host.lockMode) ? null : (
            <BuilderRail
              value={value}
              host={host}
              readOnly={readOnly}
              onChange={(next) => commit(next, form.titleFormula ?? null, hideTitle)}
            />
          )
        }
      >
        {isSharedBranch ? (
          <div className="mx-auto flex w-full max-w-2xl min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-6">
            <div className="flex min-w-0 flex-col gap-1">
              <h3 className="text-base font-medium text-foreground">{v.sharedTitle}</h3>
              <p className="text-sm break-words text-muted-foreground">
                {branchPreOpen ? v.sharedHint : v.sharedSelfHint}
              </p>
            </div>
            {!readOnly ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  disabled={!branchPreOpen}
                  onClick={() =>
                    useRouteDocStore.getState().patchStartBranch(activeBranch.id, {
                      formMode: 'custom',
                      form: structuredClone(defaultForm),
                    })
                  }
                >
                  {v.copyDefault}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={!branchPreOpen}
                  onClick={() =>
                    useRouteDocStore.getState().patchStartBranch(activeBranch.id, {
                      formMode: 'custom',
                      form: { fields: [], chips: [] },
                    })
                  }
                >
                  {v.createEmpty}
                </Button>
              </div>
            ) : null}
          </div>
        ) : (
          <BuilderSheet
            fill
            wide={wide}
            host={host}
            value={value}
            readOnly={readOnly}
            focusKey={focusKey}
            onChange={(next) => commit(next, form.titleFormula ?? null, hideTitle)}
          />
        )}
      </FormTabLayout>

      <Dialog open={revertOpen} onOpenChange={setRevertOpen}>
        <DialogContent className="nokey sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{v.revertTitle}</DialogTitle>
            <DialogDescription>{v.revertHint}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setRevertOpen(false)}>
              {ui.common.cancel}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setRevertOpen(false);
                if (activeBranch) {
                  useRouteDocStore.getState().patchStartBranch(activeBranch.id, {
                    formMode: 'shared',
                    form: null,
                  });
                }
              }}
            >
              {v.revertToShared}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
