import { Check, Plus, X } from 'lucide-react';
import { devUiStrings } from '@nodus/contracts';

import { Badge } from '@nodus/ui/components/badge';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { NodeChip } from '@nodus/ui/components/node-chip';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { DevSection } from '../dev-section.js';

/**
 * Стенд объективной проверки выравнивания (#1195): чётные размеры Button,
 * оптический центр CountBadge/NodeChip/инициалов, Select обычный и sm.
 * Пиксельный скан Playwright (dpr=3) читает `data-align-item` и сравнивает
 * центры иконок/цифр с центром контрола в обеих темах.
 */

const buttonSizes = ['xs', 'sm', 'default', 'lg', 'icon-xs', 'icon-sm', 'icon', 'icon-lg'] as const;
const counts = [1, 8, 19, 99] as const;

export function AlignmentSection() {
  return (
    <DevSection
      id="alignment"
      label={devUiStrings.alignment.label}
      hint={devUiStrings.alignment.hint}
    >
      <div className="flex flex-col gap-6" data-align-stand>
        <div className="flex flex-wrap items-end gap-3" data-align-group="buttons">
          {buttonSizes.map((size) => (
            <Button
              key={size}
              size={size}
              variant="outline"
              data-align-item={`button-${size}`}
              aria-label={`${devUiStrings.alignment.button} ${size}`}
            >
              {size.startsWith('icon') ? (
                <Plus className="size-[0.8rem]" />
              ) : (
                `${devUiStrings.alignment.button} ${size}`
              )}
            </Button>
          ))}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={devUiStrings.alignment.close}
            data-align-item="button-x"
          >
            <X className="size-[0.8rem]" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={devUiStrings.alignment.done}
            data-align-item="button-check"
          >
            <Check className="size-[0.8rem]" />
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-3" data-align-group="counts">
          {(['danger', 'primary', 'muted', 'secondary'] as const).map((tone) =>
            counts.map((count) => (
              <CountBadge
                key={`${tone}-${count}`}
                count={count}
                tone={tone}
                size={count === 99 ? 'md' : count === 19 ? 'sm' : 'xs'}
                data-align-item={`badge-${tone}-${count}`}
              />
            )),
          )}
          <Badge>{devUiStrings.alignment.badge}</Badge>
          <NodeChip tone="success">{devUiStrings.alignment.status}</NodeChip>
          <PersonAvatar name={devUiStrings.alignment.person} className="size-8" />
        </div>

        <div className="flex flex-wrap items-center gap-3" data-align-group="selects">
          <Select defaultValue="one">
            <SelectTrigger
              className="w-40"
              aria-label={devUiStrings.alignment.selectDefault}
              data-align-item="select"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="one">{devUiStrings.alignment.one}</SelectItem>
              <SelectItem value="two">{devUiStrings.alignment.two}</SelectItem>
            </SelectContent>
          </Select>
          <Select defaultValue="one">
            <SelectTrigger
              size="sm"
              className="w-24"
              aria-label={devUiStrings.alignment.selectSm}
              data-align-item="select-sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="one">{devUiStrings.alignment.one}</SelectItem>
              <SelectItem value="two">{devUiStrings.alignment.two}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </DevSection>
  );
}
