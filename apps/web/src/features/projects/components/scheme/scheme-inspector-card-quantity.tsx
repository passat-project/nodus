import type { FolderTreeNode, ProjectSchemeArea, ProjectSchemeCard } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';

import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { SchemeSelectField } from './scheme-select-field.js';

/** Секция настройки количества создаваемых задач (`single` / `per_pick`) в инспекторе карточки схемы. */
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
  const treeNameById = new Map((folderTree ?? []).map((n) => [n.id, n.name] as const));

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
        {card.quantity.kind === 'per_pick' ? (
          <>
            <SchemeSelectField
              value={card.quantity.source}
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
                onChange({
                  ...card,
                  quantity: {
                    ...(card.quantity as Extract<
                      ProjectSchemeCard['quantity'],
                      { kind: 'per_pick' }
                    >),
                    source: source as 'employees' | 'departments' | 'field' | 'scheme_areas',
                  },
                })
              }
            />
            {card.quantity.source === 'scheme_areas' && areas.length > 0 ? (
              <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/20 p-2.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {s.cardPickDefaultAreasLabel}
                </span>
                {areas.map((a) => {
                  const q = card.quantity as Extract<
                    ProjectSchemeCard['quantity'],
                    { kind: 'per_pick' }
                  >;
                  const checked = (q.defaultAreaIds ?? []).includes(a.id);
                  return (
                    <label
                      key={a.id}
                      className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
                    >
                      <Checkbox
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={(next) => {
                          const set = new Set(q.defaultAreaIds ?? []);
                          if (next === true) set.add(a.id);
                          else set.delete(a.id);
                          onChange({ ...card, quantity: { ...q, defaultAreaIds: [...set] } });
                        }}
                      />
                      <span className="truncate">
                        {treeNameById.get(a.treeNodeId) ?? a.treeNodeId}
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </PanelField>
  );
}
