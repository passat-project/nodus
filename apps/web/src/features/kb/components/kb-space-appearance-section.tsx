import { KB_SPACE_ICONS, ui, type KbSpaceIcon } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { kbSpaceIconComponent, kbSpaceToneColor } from '../lib/kb-icons.js';

const t = ui.kb;

/**
 * Секция выбора значка, акцентного цвета и куратора базы знаний в `KbSpaceDialog` (#1208).
 * Вынесена по правилу I5 (≤ 300 строк).
 */
export function KbSpaceAppearanceSection({
  icon,
  tone,
  curatorId,
  users,
  onIconChange,
  onToneChange,
  onCuratorChange,
}: {
  icon: KbSpaceIcon;
  tone: number;
  curatorId: string;
  users: readonly { id: string; displayName: string }[];
  onIconChange: (icon: KbSpaceIcon) => void;
  onToneChange: (tone: number) => void;
  onCuratorChange: (userId: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">{t.fieldIcon}</label>
        <div className="grid grid-cols-6 gap-1">
          {KB_SPACE_ICONS.map((key) => {
            const Icon = kbSpaceIconComponent(key);
            return (
              <button
                key={key}
                type="button"
                onClick={() => onIconChange(key)}
                className={cn(
                  'flex size-8 items-center justify-center rounded-lg border transition-colors',
                  icon === key
                    ? 'border-primary bg-accent text-foreground'
                    : 'border-border bg-card text-muted-foreground hover:bg-accent/50',
                )}
              >
                <Icon className="size-4" />
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-3">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">{t.fieldTone}</label>
          <div className="flex items-center gap-2">
            {[1, 2, 3, 4, 5, 6].map((idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => onToneChange(idx)}
                style={{ backgroundColor: kbSpaceToneColor(idx) }}
                aria-label={`${t.fieldTone} ${idx}`}
                className={cn(
                  'size-6 rounded-full transition-transform',
                  tone === idx && 'ring-2 ring-foreground ring-offset-2 ring-offset-card',
                )}
              />
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">{t.fieldCurator}</label>
          <select
            value={curatorId}
            onChange={(event) => onCuratorChange(event.target.value)}
            className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-foreground"
          >
            <option value="">{t.noCurator}</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.displayName}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}
