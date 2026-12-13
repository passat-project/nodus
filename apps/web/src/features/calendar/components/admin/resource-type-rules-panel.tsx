import { ui, type ResourceType, type ResourceTypeDefaultScale } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { RESOURCE_ICON_LIST, RESOURCE_TONES } from '../../lib/resource-visual.js';

/** Черновик правил типа ресурса для вкладки «Правила». */
export interface ResourceTypeRulesDraft {
  name: string;
  icon: string;
  color: string;
  defaultScale: ResourceTypeDefaultScale;
  allowOpenEnded: boolean;
  allowQuantityPool: boolean;
  bookableInMeeting: boolean;
  requiresApproval: boolean;
  linkedResourceTypeId: string | null;
  linkedResourceOptional: boolean;
}

/** Значение-заглушка для Select, когда связанный тип ресурса не выбран. */
const NONE_LINKED = '__none__';

/** Строка настройки-переключателя в едином стиле окон настроек Nodus. */
function RuleSwitchRow({
  label,
  hint,
  checked,
  disabled,
  onCheckedChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start justify-between gap-4 rounded-xl border border-border bg-card px-4 py-3">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{label}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
    </label>
  );
}

/** Вкладка «Правила» редактора типа ресурса (`Автоматизация → Ресурсы`, #470). */
export function ResourceTypeRulesPanel({
  draft,
  allTypes,
  currentTypeId,
  readOnly,
  onChange,
}: {
  draft: ResourceTypeRulesDraft;
  allTypes: readonly ResourceType[];
  currentTypeId: string;
  readOnly: boolean;
  onChange: (patch: Partial<ResourceTypeRulesDraft>) => void;
}) {
  const f = ui.calendar.admin.fields;
  const s = ui.calendar.resources.scales;
  const linkableTypes = allTypes.filter(
    (type) => type.id !== currentTypeId && type.archivedAt === null,
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className="mx-auto flex max-w-2xl flex-col gap-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium text-foreground">{f.name}</label>
            <Input
              value={draft.name}
              disabled={readOnly}
              onChange={(e) => onChange({ name: e.target.value })}
              placeholder={f.namePlaceholder}
              className="h-8 shrink-0"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium text-foreground">{f.defaultScale}</label>
            <Select
              value={draft.defaultScale}
              disabled={readOnly}
              onValueChange={(val) => onChange({ defaultScale: val as ResourceTypeDefaultScale })}
            >
              <SelectTrigger className="h-8 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="day">{s.day}</SelectItem>
                <SelectItem value="week">{s.week}</SelectItem>
                <SelectItem value="month">{s.month}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-foreground">{f.icon}</span>
            <div className="flex flex-wrap gap-1.5">
              {RESOURCE_ICON_LIST.map(({ name: iconName, label: iconLabel, Icon }) => (
                <button
                  key={iconName}
                  type="button"
                  disabled={readOnly}
                  onClick={() => onChange({ icon: iconName })}
                  aria-label={iconLabel}
                  title={iconLabel}
                  className={cn(
                    'flex size-8 items-center justify-center rounded-lg border transition-colors',
                    draft.icon === iconName
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border bg-card text-muted-foreground hover:bg-accent',
                  )}
                >
                  <Icon className="size-4" strokeWidth={1.75} />
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-foreground">{f.color}</span>
            <div className="flex flex-wrap gap-2 pt-1">
              {RESOURCE_TONES.map((tone) => (
                <button
                  key={tone.key}
                  type="button"
                  disabled={readOnly}
                  title={tone.label}
                  onClick={() => onChange({ color: tone.key })}
                  className={cn(
                    'flex size-6 items-center justify-center rounded-full border',
                    draft.color === tone.key
                      ? 'border-foreground ring-2 ring-ring'
                      : 'border-transparent',
                  )}
                >
                  <span className={cn('size-4 rounded-full', tone.dot)} />
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-2.5">
          <RuleSwitchRow
            label={f.allowOpenEnded}
            hint={f.allowOpenEndedHint}
            checked={draft.allowOpenEnded}
            disabled={readOnly}
            onCheckedChange={(v) => onChange({ allowOpenEnded: v })}
          />
          <RuleSwitchRow
            label={f.allowQuantityPool}
            hint={f.allowQuantityPoolHint}
            checked={draft.allowQuantityPool}
            disabled={readOnly}
            onCheckedChange={(v) => onChange({ allowQuantityPool: v })}
          />
          <RuleSwitchRow
            label={f.bookableInMeeting}
            hint={f.bookableInMeetingHint}
            checked={draft.bookableInMeeting}
            disabled={readOnly}
            onCheckedChange={(v) => onChange({ bookableInMeeting: v })}
          />
          <RuleSwitchRow
            label={f.requiresApproval}
            hint={f.requiresApprovalHint}
            checked={draft.requiresApproval}
            disabled={readOnly}
            onCheckedChange={(v) => onChange({ requiresApproval: v })}
          />
        </div>

        <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium text-foreground">{f.linkedResourceType}</label>
            <Select
              value={draft.linkedResourceTypeId ?? NONE_LINKED}
              disabled={readOnly}
              onValueChange={(val) =>
                onChange({ linkedResourceTypeId: val === NONE_LINKED ? null : val })
              }
            >
              <SelectTrigger className="h-8 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value={NONE_LINKED}>{f.linkedResourceNone}</SelectItem>
                {linkableTypes.map((type) => (
                  <SelectItem key={type.id} value={type.id}>
                    {type.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {draft.linkedResourceTypeId ? (
            <label className="flex items-start justify-between gap-4 pt-1">
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">
                  {f.linkedResourceOptional}
                </span>
                <span className="text-xs text-muted-foreground">
                  {f.linkedResourceOptionalHint}
                </span>
              </span>
              <Switch
                checked={draft.linkedResourceOptional}
                disabled={readOnly}
                onCheckedChange={(v) => onChange({ linkedResourceOptional: v })}
              />
            </label>
          ) : null}
        </div>
      </div>
    </div>
  );
}
