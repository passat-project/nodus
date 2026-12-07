import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ListTodo, Mail, FolderTree } from 'lucide-react';
import type { ListEntity, SavedView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { useNodeKinds } from '../../../shared/api/node-kinds.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { ModeChoices } from '../../../shared/ui/panel/panel-kit.js';
import { FilterFieldControl } from '../../../shared/views/filter-field-control.js';
import { FilterPanelExtSections } from '../../../shared/views/filter-panel-ext.js';
import type {
  FilterFieldDef,
  FilterState,
  FilterValue,
} from '../../../shared/views/list-filters.js';
import {
  groupFieldOptions,
  numericFieldOptions,
} from '../../../shared/views/list-ext/list-field-options.js';
import {
  isPersistableFilterField,
  persistablePredicates,
  splitViewFilter,
} from '../../../shared/views/list-ext/list-ext-predicates.js';
import { predicatesToFilterState } from '../../../shared/views/list-ext/predicates-to-filter-state.js';
import { useListExt } from '../../../shared/views/list-ext/use-list-ext.js';
import {
  useCreateSavedView,
  useUpdateSavedView,
} from '../../../shared/views/list-ext/saved-views-api.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import { useFilterDefsOfEntity } from '../lib/view-tab-filter-defs.js';

const ENTITY_CHOICES: { entity: ListEntity; label: string; icon: typeof ListTodo }[] = [
  { entity: 'task', label: ui.lists.tabs.entityTask, icon: ListTodo },
  { entity: 'letter', label: ui.lists.tabs.entityLetter, icon: Mail },
  { entity: 'folder', label: ui.lists.tabs.entityFolder, icon: FolderTree },
];

/** Сеансовый (не persisted) набор фильтров диалога: та же форма, что у
 *  ListToolbarState — панель фильтра работает без изменений. */
function useEphemeralFilters() {
  const [filters, setFilters] = useState<FilterState>({});
  const setFilter = (id: string, value: FilterValue) => {
    setFilters((prev) => {
      const next = { ...prev };
      if (value === undefined || value === '') delete next[id];
      else next[id] = value;
      return next;
    });
  };
  return {
    toolbar: {
      query: '',
      setQuery: () => undefined,
      filters,
      setFilter,
      setFilters: (state: FilterState) => setFilters({ ...state }),
      resetAll: () => setFilters({}),
      presets: [] as FilterPreset[],
      pinnedId: undefined,
      savePreset: () => undefined,
      deletePreset: () => undefined,
      togglePin: () => undefined,
    },
    filters,
  };
}

/**
 * Окно вкладки-списка проекта (#435): создание («+» полосы вкладок →
 * «Новый список») и правка настроек существующей (карандаш тулбара вкладки):
 * что показывать (задачи этого проекта / письма / папки) → та же панель
 * фильтра, что в журналах (условия, колонки задаются шестерёнкой вкладки,
 * группировка, итоги) → название и доступ (общая проектная — руководство,
 * личная — себе) → «Сохранить вкладкой». В правке сущность и уровень не
 * меняются (рамка и права — место хранения), патчится всё остальное.
 * Рамку проекта окно не предлагает снять — условий projectId в панели нет.
 */
export function ProjectAddListTabDialog({
  projectId,
  canManage,
  editView,
  open,
  onOpenChange,
  onSaved,
}: {
  projectId: string;
  /** Руководство проекта: может сохранить общую вкладку (сервер решает). */
  canManage: boolean;
  /** Правка существующего списка: подставить его настройки, PATCH вместо POST. */
  editView?: SavedView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (view: SavedView) => void;
}) {
  const t = ui.lists.tabs;
  const [entity, setEntity] = useState<ListEntity>(editView?.entity ?? 'task');
  const [name, setName] = useState(editView?.name ?? '');
  const [level, setLevel] = useState<'personal' | 'project'>(
    editView?.level === 'project' ? 'project' : 'personal',
  );
  const { toolbar } = useEphemeralFilters();
  const ext = useListExt();
  const defs = useFilterDefsOfEntity(entity);
  const { data: definitions } = useCustomFieldDefinitions(
    entity === 'folder' ? 'node' : entity === 'registry_row' ? 'registry' : entity,
  );
  const definitionList = useMemo(() => definitions ?? [], [definitions]);
  const { data: nodeKinds } = useNodeKinds();
  const folderIndicators = useMemo(
    () => (entity === 'folder' ? (nodeKinds ?? []).flatMap((k) => k.indicators ?? []) : undefined),
    [entity, nodeKinds],
  );
  const groupFields = useMemo(
    () => groupFieldOptions(entity, definitionList, folderIndicators),
    [entity, definitionList, folderIndicators],
  );
  const numericFields = useMemo(
    () => numericFieldOptions(entity, definitionList, folderIndicators),
    [entity, definitionList, folderIndicators],
  );
  const createView = useCreateSavedView();
  const updateView = useUpdateSavedView();
  // Сохраняется только то, что вид умеет хранить (атрибуты, стадия,
  // состояние): прочие поля журнала окно не показывает — иначе условие
  // «Ответственный» молча терялось бы при сохранении.
  const predicates = useMemo(
    () => persistablePredicates(toolbar.filters, definitionList),
    [toolbar.filters, definitionList],
  );

  // Правка: подставить настройки существующего списка (условия в форму
  // панели, сортировку/группировку/итоги — в состояние расширения).
  // Панель — только из условий, которые она выражает без потерь; остальное
  // (тип записи, деньги, ne/filled…) остаётся базой и сохраняется как есть
  // (`splitViewFilter`, #1076). Ждём реестр атрибутов: без него условия по
  // атрибутам не перевести, и они ушли бы в базу недоступными для правки.
  const definitionsReady = definitions !== undefined;
  useEffect(() => {
    if (!open || !editView || !definitionsReady) return;
    toolbar.setFilters(
      predicatesToFilterState(splitViewFilter(editView.filter, definitionList).panel),
    );
    ext.applyViewExt(editView);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- подстановка при открытии
  }, [open, editView, definitionsReady]);

  // Смена «что показывать» — новый список: прежние условия принадлежат
  // другой сущности и не переносятся (иначе атрибут задач у писем читался
  // бы «удалённым» — волна владельца 28.11).
  const entityRef = useRef(entity);
  useEffect(() => {
    if (entityRef.current === entity) return;
    entityRef.current = entity;
    toolbar.resetAll();
    ext.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- только смена сущности
  }, [entity]);

  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    // Правка существующего: рамку/уровень/сущность не трогаем (место
    // хранения и права), патчим имя и настройки выборки.
    if (editView) {
      updateView.mutate(
        {
          id: editView.id,
          body: {
            name: trimmed,
            filter: [...splitViewFilter(editView.filter, definitionList).base, ...predicates].slice(
              0,
              10,
            ),
            sort: ext.sort,
            group: ext.group ?? null,
            totals: ext.totals,
          },
        },
        {
          onSuccess: (view) => {
            toast.success(t.changesSaved, { description: view.name });
            onSaved(view);
            onOpenChange(false);
          },
          onError: () => toast.error(t.saveTabEditError),
        },
      );
      return;
    }
    createView.mutate(
      {
        name: trimmed,
        entity,
        scope: { kind: 'project', projectId },
        level,
        filter: predicates,
        sort: ext.sort,
        group: ext.group,
        totals: ext.totals,
        columns: [],
      },
      {
        onSuccess: (view) => {
          toast.success(ui.lists.panel.viewSaved, { description: view.name });
          onSaved(view);
          onOpenChange(false);
          setName('');
          setEntity('task');
          setLevel('personal');
          toolbar.resetAll();
          ext.reset();
        },
        onError: () => toast.error(t.saveTabError),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Грамматика окон с пополняемыми данными (#1076): мимо-клик не теряет
          настройку, углового крестика нет — «Отмена» или Esc; линий-разделителей
          у шапки и футера нет. Высота ФИКСИРОВАННАЯ: кнопки не прыгают при смене
          «что показывать» — скроллится только тело. */}
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onInteractOutside={(event) => event.preventDefault()}
        className="flex h-[min(46rem,90vh)] w-full flex-col gap-5 overflow-hidden p-5 sm:max-w-3xl"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{editView ? t.editListTitle : t.addListTitle}</DialogTitle>
        </DialogHeader>
        <div className="-m-1.5 flex min-h-0 flex-1 scroll-fade-y flex-col gap-5 overflow-x-hidden overflow-y-auto p-1.5">
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-[13px] text-muted-foreground">{t.tabName}</span>
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.tabNamePlaceholder}
            />
          </label>

          {/* Выбор сущности — только созданию: у существующего списка сущность
              менять нельзя (рамка и настройки принадлежат ей). */}
          {editView ? null : (
            <div className="flex min-w-0 flex-col gap-1.5">
              <span className="text-[13px] text-muted-foreground">{t.whatToShow}</span>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={t.whatToShow}>
                {ENTITY_CHOICES.map((choice) => (
                  <button
                    key={choice.entity}
                    type="button"
                    role="radio"
                    aria-checked={entity === choice.entity}
                    onClick={() => setEntity(choice.entity)}
                    className={cn(
                      'flex h-10 min-w-0 items-center gap-2 rounded-lg border px-3 text-left text-sm transition-colors',
                      entity === choice.entity
                        ? 'border-primary bg-primary/5 text-foreground'
                        : 'border-border text-secondary-foreground hover:bg-accent/60',
                    )}
                  >
                    <choice.icon className="size-4 shrink-0" strokeWidth={1.75} />
                    <span className="min-w-0 truncate">{choice.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Условия — те же поля, что в панели фильтра журналов, но без колонки
              пресетов (сохранять фильтр внутри окна сохранения списка — лишнее):
              двумя колонками, ниже — группировка и итоги. */}
          <section className="flex min-w-0 flex-col gap-3">
            <NodeLabel label={t.conditions} />
            <div className="grid min-w-0 grid-cols-2 gap-x-6 gap-y-2.5">
              {(defs as FilterFieldDef<never>[])
                .filter((def) => !def.hidden && isPersistableFilterField(def.id))
                .map((def) => (
                  <FilterFieldControl
                    key={def.id}
                    def={def}
                    value={toolbar.filters[def.id]}
                    onChange={(value) => toolbar.setFilter(def.id, value)}
                  />
                ))}
            </div>
            <FilterPanelExtSections
              state={ext}
              groupFields={groupFields}
              numericFields={numericFields}
            />
          </section>

          {/* Уровень доступа — только созданию: у существующего списка уровень
              не меняется (права и место хранения). */}
          {canManage && !editView ? (
            <section className="flex min-w-0 flex-col gap-3">
              <NodeLabel label={t.access} />
              <ModeChoices<'project' | 'personal'>
                value={level}
                disabled={false}
                ariaLabel={t.access}
                options={[
                  { value: 'project', label: t.accessProject, hint: t.accessProjectHint },
                  { value: 'personal', label: t.accessPersonal, hint: t.accessPersonalHint },
                ]}
                onChange={setLevel}
              />
            </section>
          ) : null}
          <p className="text-xs text-muted-foreground">{t.configure}</p>
        </div>
        <DialogFooter className="shrink-0">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {ui.common.cancel}
          </Button>
          <Button
            disabled={!name.trim() || (editView ? updateView : createView).isPending}
            onClick={save}
          >
            {editView ? t.saveTabEdit : t.saveTab}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
