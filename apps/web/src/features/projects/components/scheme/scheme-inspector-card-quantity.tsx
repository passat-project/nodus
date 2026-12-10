import type { FolderTreeNode, ProjectSchemeArea, ProjectSchemeCard } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';

import { useDepartmentsList } from '../../../../shared/api/departments-list.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { PanelField, SwitchRow } from '../../../../shared/ui/panel/panel-kit.js';
import { SchemeSelectField } from './scheme-select-field.js';

type PerPickQuantity = Extract<ProjectSchemeCard['quantity'], { kind: 'per_pick' }>;

/** Секция настройки количества создаваемых задач (`single` / `per_pick`) в инспекторе карточки схемы (#38 п.4). */
export function SchemeCardQuantityFields({
  card,
  areas,
  folderTree,
  disabled,
  onChange,
}: {
  card: ProjectSchemeCard;
  areas: readonly ProjectSchemeArea[];
  folderTree: readonly FolderTreeNode[] | null | undefined;
  disabled: boolean;
  onChange: (next: ProjectSchemeCard) => void;
}) {
  const s = ui.projectScheme.scheme;
  const departments = useDepartmentsList();
  const { data: fieldDefs = [] } = useCustomFieldDefinitions();
  const treeNameById = new Map((folderTree ?? []).map((n) => [n.id, n.name] as const));

  const perPick = card.quantity.kind === 'per_pick' ? card.quantity : null;
  const patchPerPick = (patch: Partial<PerPickQuantity>) => {
    if (!perPick) return;
    onChange({ ...card, quantity: { ...perPick, ...patch } });
  };

  return (
    <PanelField label={s.cardQuantityLabel}>
      <div className="flex flex-col gap-2">
        <SchemeSelectField
          value={card.quantity.kind}
          options={[
            { value: 'single', label: s.quantitySingle },
            { value: 'per_pick', label: s.quantityPerPick },
          ]}
          placeholder={s.quantitySingle}
          ariaLabel={s.cardQuantityLabel}
          disabled={disabled}
          onChange={(kind) => {
            if (kind === 'per_pick') {
              onChange({
                ...card,
                quantity: {
                  kind: 'per_pick',
                  source: 'scheme_areas',
                  areaIds: areas.map((a) => a.id),
                  defaultAreaIds: [],
                  reusePreviousOnRepeat: false,
                  untilClosed: true,
                  assignToPicked: true,
                },
              });
            } else {
              onChange({ ...card, quantity: { kind: 'single' } });
            }
          }}
        />
        {perPick ? (
          <>
            <SchemeSelectField
              value={perPick.source}
              options={[
                { value: 'scheme_areas', label: s.pickSourceSchemeAreas },
                { value: 'employees', label: s.pickSourceEmployees },
                { value: 'departments', label: s.pickSourceDepartments },
                { value: 'field', label: s.pickSourceField },
              ]}
              placeholder={s.cardPickSourceLabel}
              ariaLabel={s.cardPickSourceLabel}
              disabled={disabled}
              onChange={(source) =>
                patchPerPick({
                  source: source as PerPickQuantity['source'],
                })
              }
            />

            {perPick.source === 'scheme_areas' && areas.length > 0 ? (
              <>
                <div className="flex flex-col gap-1.5 rounded-lg bg-muted/30 p-2.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    {s.cardPickAreasLabel}
                  </span>
                  {areas.map((a) => {
                    const label = treeNameById.get(a.treeNodeId) ?? a.treeNodeId;
                    const checked = (perPick.areaIds ?? []).includes(a.id);
                    return (
                      <label
                        key={`cand-${a.id}`}
                        className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
                      >
                        <Checkbox
                          checked={checked}
                          disabled={disabled}
                          onCheckedChange={(next) => {
                            const set = new Set(perPick.areaIds ?? []);
                            if (next === true) set.add(a.id);
                            else set.delete(a.id);
                            const nextDefaults = (perPick.defaultAreaIds ?? []).filter((id) =>
                              set.has(id),
                            );
                            patchPerPick({ areaIds: [...set], defaultAreaIds: nextDefaults });
                          }}
                        />
                        <span className="truncate" title={label}>
                          {label}
                        </span>
                      </label>
                    );
                  })}
                </div>
                <div className="flex flex-col gap-1.5 rounded-lg bg-muted/30 p-2.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    {s.cardPickDefaultAreasLabel}
                  </span>
                  {areas
                    .filter((a) => (perPick.areaIds ?? []).includes(a.id))
                    .map((a) => {
                      const label = treeNameById.get(a.treeNodeId) ?? a.treeNodeId;
                      const checked = (perPick.defaultAreaIds ?? []).includes(a.id);
                      return (
                        <label
                          key={`def-${a.id}`}
                          className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
                        >
                          <Checkbox
                            checked={checked}
                            disabled={disabled}
                            onCheckedChange={(next) => {
                              const set = new Set(perPick.defaultAreaIds ?? []);
                              if (next === true) set.add(a.id);
                              else set.delete(a.id);
                              patchPerPick({ defaultAreaIds: [...set] });
                            }}
                          />
                          <span className="truncate" title={label}>
                            {label}
                          </span>
                        </label>
                      );
                    })}
                </div>
              </>
            ) : null}

            {perPick.source === 'departments' && departments.length > 0 ? (
              <div className="flex flex-col gap-1.5 rounded-lg bg-muted/30 p-2.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {s.cardPickDepartmentsLabel}
                </span>
                {departments.map((dept) => {
                  const checked = (perPick.departmentIds ?? []).includes(dept.id);
                  return (
                    <label
                      key={dept.id}
                      className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
                    >
                      <Checkbox
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={(next) => {
                          const set = new Set(perPick.departmentIds ?? []);
                          if (next === true) set.add(dept.id);
                          else set.delete(dept.id);
                          patchPerPick({ departmentIds: [...set] });
                        }}
                      />
                      <span className="truncate" title={dept.name}>
                        {dept.name}
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : null}

            {perPick.source === 'field' ? (
              <SchemeSelectField
                value={perPick.field ?? null}
                options={fieldDefs.map((d) => ({ value: `cf.${d.id}`, label: d.name }))}
                placeholder={s.cardPickFieldLabel}
                ariaLabel={s.cardPickFieldLabel}
                disabled={disabled}
                onChange={(field) => patchPerPick({ field: field as `cf.${string}` })}
              />
            ) : null}

            <div className="flex flex-col gap-3 pt-1">
              <SwitchRow
                title={s.cardUntilClosedLabel}
                checked={Boolean(perPick.untilClosed)}
                disabled={disabled}
                onChange={(untilClosed) => patchPerPick({ untilClosed })}
              />
              <SwitchRow
                title={s.cardAssignToPickedLabel}
                checked={perPick.assignToPicked !== false}
                disabled={disabled}
                onChange={(assignToPicked) => patchPerPick({ assignToPicked })}
              />
              <SwitchRow
                title={s.cardReusePreviousLabel}
                checked={Boolean(perPick.reusePreviousOnRepeat)}
                disabled={disabled}
                onChange={(reusePreviousOnRepeat) => patchPerPick({ reusePreviousOnRepeat })}
              />
            </div>
          </>
        ) : null}
      </div>
    </PanelField>
  );
}
