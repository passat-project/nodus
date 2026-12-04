import { Check, Plus, X } from 'lucide-react';
import { useState } from 'react';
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

import {
  EntityPickerOption,
  EntityPickerPopover,
} from '../../../shared/ui/entity-picker-popover.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { SegmentedControl } from '../../../shared/ui/segmented-control.js';
import { DevSection } from '../dev-section.js';

/**
 * Стенд объективной проверки выравнивания (#1195): чётные размеры Button,
 * оптический центр CountBadge/NodeChip/инициалов, Select обычный и sm.
 * Пиксельный скан Playwright (dpr=3) читает `data-align-item` и сравнивает
 * центры иконок/цифр с центром контрола в обеих темах.
 */

const buttonSizes = ['xs', 'sm', 'default', 'lg', 'icon-xs', 'icon-sm', 'icon', 'icon-lg'] as const;
const counts = [1, 8, 19, 99, 100] as const;

export function AlignmentSection() {
  const [segment, setSegment] = useState<'one' | 'two'>('one');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const pickerOptions = [devUiStrings.alignment.pickA, devUiStrings.alignment.pickB].filter(
    (option) => option.toLowerCase().includes(pickerQuery.trim().toLowerCase()),
  );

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
                size={count >= 99 ? 'md' : count >= 19 ? 'sm' : 'xs'}
                data-align-item={`badge-${tone}-${count}`}
              />
            )),
          )}
          <Badge data-align-item="badge">
            <span aria-hidden className="size-[0.3rem] rounded-full bg-current" />
            {devUiStrings.alignment.badge}
          </Badge>
          <span data-align-item="node-chip" className="inline-flex">
            <NodeChip tone="success">
              <span aria-hidden className="size-[0.3rem] rounded-full bg-current" />
              {devUiStrings.alignment.status}
            </NodeChip>
          </span>
          <PersonAvatar name={devUiStrings.alignment.person} className="size-8" />
        </div>

        <div className="flex flex-wrap items-center gap-3" data-align-group="segmented">
          <SegmentedControl
            value={segment}
            options={[
              { value: 'one', label: devUiStrings.alignment.segmentOne },
              { value: 'two', label: devUiStrings.alignment.segmentTwo },
            ]}
            onChange={setSegment}
            ariaLabel={devUiStrings.alignment.segmented}
            size="sm"
          />
          <SegmentedControl
            value={segment}
            options={[
              { value: 'one', label: devUiStrings.alignment.segmentOne },
              { value: 'two', label: devUiStrings.alignment.segmentTwo },
            ]}
            onChange={setSegment}
            ariaLabel={devUiStrings.alignment.segmented}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3" data-align-group="pickers">
          <EntityPickerPopover
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            width="inline"
            trigger={
              <Button
                variant="outline"
                data-align-item="entity-picker-trigger"
                aria-label={devUiStrings.alignment.pickLabel}
              >
                {devUiStrings.alignment.pickLabel}
              </Button>
            }
            searchValue={pickerQuery}
            onSearchChange={setPickerQuery}
            searchPlaceholder={devUiStrings.alignment.pickPlaceholder}
            searchAriaLabel={devUiStrings.alignment.pickPlaceholder}
            isEmpty={pickerOptions.length === 0}
            emptyText={devUiStrings.alignment.pickEmpty}
          >
            {pickerOptions.map((option, index) => (
              <EntityPickerOption
                key={option}
                selected={index === 0}
                onSelect={() => setPickerOpen(false)}
              >
                {option}
              </EntityPickerOption>
            ))}
          </EntityPickerPopover>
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
