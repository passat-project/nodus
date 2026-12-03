import { KB_SPACE_ICONS, ui, type KbSpaceIcon } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import { kbSpaceIconComponent, kbSpaceToneColor } from '../lib/kb-icons.js';

const t = ui.kb;

/** Служебное значение для пункта «Не назначен» в Radix Select (пустая строка не допускается). */
const NONE_CURATOR_VALUE = '__none__';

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
    <div className="space-y-4">
      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-muted-foreground">{t.fieldIcon}</span>
        <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-12">
          {KB_SPACE_ICONS.map((key) => {
            const Icon = kbSpaceIconComponent(key);
            return (
              <button
                key={key}
                type="button"
                onClick={() => onIconChange(key)}
                className={cn(
                  'flex h-8 w-full items-center justify-center rounded-lg border transition-colors',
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

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <span className="block text-xs font-medium text-muted-foreground">{t.fieldTone}</span>
          <div className="flex h-8 items-center gap-2.5 px-0.5">
            {[1, 2, 3, 4, 5, 6].map((idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => onToneChange(idx)}
                style={{ backgroundColor: kbSpaceToneColor(idx) }}
                aria-label={`${t.fieldTone} ${idx}`}
                className={cn(
                  'size-6 shrink-0 rounded-full transition-transform',
                  tone === idx && 'ring-2 ring-foreground ring-offset-2 ring-offset-popover',
                )}
              />
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <span className="block text-xs font-medium text-muted-foreground">{t.fieldCurator}</span>
          <Select
            value={curatorId || NONE_CURATOR_VALUE}
            onValueChange={(value) => onCuratorChange(value === NONE_CURATOR_VALUE ? '' : value)}
          >
            <SelectTrigger aria-label={t.fieldCurator} className="h-8 w-full bg-card">
              <SelectValue placeholder={t.noCurator} />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={NONE_CURATOR_VALUE}>{t.noCurator}</SelectItem>
              {users.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {u.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>
  );
}
