import { ui } from '@nodus/contracts';
import { ChevronDown, ChevronUp, Plus, X } from 'lucide-react';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import type { PollDeadlinePreset } from './poll-deadline-presets.js';

/** Секция списка вариантов ответа в окне создания/правки опроса (#1359). */
export function PollCreateOptionsSection({
  formId,
  options,
  onUpdate,
  onAdd,
  onRemove,
  onMove,
  onFocusIndex,
}: {
  formId: string;
  options: string[];
  onUpdate: (index: number, value: string) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
  onMove: (index: number, delta: -1 | 1) => void;
  onFocusIndex: (index: number) => void;
}) {
  const remaining = Math.max(0, 12 - options.length);
  const canAddOption = remaining > 0;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{ui.chat.poll.options}</span>
        <span className="text-xs text-muted-foreground">
          {ui.chat.poll.optionsRemaining(remaining)}
        </span>
      </div>
      {options.map((option, index) => (
        <div key={index} className="flex items-center gap-1">
          <div className="flex shrink-0 flex-col">
            <button
              type="button"
              disabled={index === 0}
              onClick={() => onMove(index, -1)}
              aria-label={ui.chat.poll.moveOptionUp}
              title={ui.chat.poll.moveOptionUp}
              className="inline-flex h-4 w-5 items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-25"
            >
              <ChevronUp className="size-[0.6rem]" strokeWidth={2.2} />
            </button>
            <button
              type="button"
              disabled={index === options.length - 1}
              onClick={() => onMove(index, 1)}
              aria-label={ui.chat.poll.moveOptionDown}
              title={ui.chat.poll.moveOptionDown}
              className="inline-flex h-4 w-5 items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-25"
            >
              <ChevronDown className="size-[0.6rem]" strokeWidth={2.2} />
            </button>
          </div>
          <Input
            id={`${formId}-option-${index}`}
            value={option}
            onChange={(event) => onUpdate(index, event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (index + 1 < options.length) {
                onFocusIndex(index + 1);
              } else if (canAddOption && option.trim()) {
                onAdd();
              }
            }}
            placeholder={`${ui.chat.poll.optionPlaceholder} ${index + 1}`}
            maxLength={100}
            aria-label={`${ui.chat.poll.optionPlaceholder} ${index + 1}`}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0 text-muted-foreground"
            aria-label={ui.chat.poll.removeOption}
            title={ui.chat.poll.removeOption}
            disabled={options.length <= 2}
            onClick={() => onRemove(index)}
          >
            <X className="size-4" strokeWidth={1.75} />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="self-start text-muted-foreground"
        disabled={!canAddOption}
        onClick={onAdd}
      >
        <Plus className="size-4" strokeWidth={1.75} />
        {ui.chat.poll.addOption}
      </Button>
    </div>
  );
}

/** Секция переключателей настроек и быстрых пресетов срока автозакрытия (#1359). */
export function PollCreateSettingsSection({
  isDirect,
  multiple,
  onMultipleChange,
  anonymous,
  onAnonymousChange,
  revote,
  onRevoteChange,
  allowAddOptions,
  onAllowAddOptionsChange,
  closeAtEnabled,
  onCloseAtEnabledChange,
  deadlinePreset,
  onPreset,
  closeAt,
  onCloseAtChange,
}: {
  isDirect: boolean;
  multiple: boolean;
  onMultipleChange: (value: boolean) => void;
  anonymous: boolean;
  onAnonymousChange: (value: boolean) => void;
  revote: boolean;
  onRevoteChange: (value: boolean) => void;
  allowAddOptions: boolean;
  onAllowAddOptionsChange: (value: boolean) => void;
  closeAtEnabled: boolean;
  onCloseAtEnabledChange: (value: boolean) => void;
  deadlinePreset: PollDeadlinePreset;
  onPreset: (preset: PollDeadlinePreset) => void;
  closeAt: string;
  onCloseAtChange: (value: string) => void;
}) {
  const presets: Array<{ id: PollDeadlinePreset; label: string }> = [
    { id: '1h', label: ui.chat.poll.deadlinePreset1h },
    { id: 'today18', label: ui.chat.poll.deadlinePresetToday18 },
    { id: 'tomorrow12', label: ui.chat.poll.deadlinePresetTomorrow12 },
    { id: 'custom', label: ui.chat.poll.deadlinePresetCustom },
  ];

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-muted/20 p-3">
      <SettingRow
        id="poll-multiple"
        checked={multiple}
        onCheckedChange={onMultipleChange}
        title={ui.chat.poll.multiple}
        hint={ui.chat.poll.multipleHint}
      />
      {isDirect ? (
        <p className="text-xs text-muted-foreground">{ui.chat.poll.anonymousDirectHint}</p>
      ) : (
        <SettingRow
          id="poll-anonymous"
          checked={anonymous}
          onCheckedChange={onAnonymousChange}
          title={ui.chat.poll.anonymous}
          hint={ui.chat.poll.anonymousHint}
        />
      )}
      <SettingRow
        id="poll-revote"
        checked={revote}
        onCheckedChange={onRevoteChange}
        title={ui.chat.poll.revote}
        hint={ui.chat.poll.revoteHint}
      />
      <SettingRow
        id="poll-allow-add-options"
        checked={!anonymous && allowAddOptions}
        onCheckedChange={onAllowAddOptionsChange}
        disabled={anonymous}
        title={ui.chat.poll.allowAddOptions}
        hint={
          anonymous ? ui.chat.poll.allowAddOptionsAnonymousHint : ui.chat.poll.allowAddOptionsHint
        }
      />
      <div className="flex flex-col gap-2">
        <SettingRow
          id="poll-close-at"
          checked={closeAtEnabled}
          onCheckedChange={onCloseAtEnabledChange}
          title={ui.chat.poll.closeAt}
          hint={ui.chat.poll.closeAtHint}
        />
        {closeAtEnabled ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-1.5">
              {presets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onPreset(preset.id)}
                  className={cn(
                    'h-7 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                    deadlinePreset === preset.id
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-card text-muted-foreground hover:text-foreground',
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <Input
              type="datetime-local"
              value={closeAt}
              onChange={(event) => onCloseAtChange(event.target.value)}
              aria-label={ui.chat.poll.closeAt}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function SettingRow({
  id,
  checked,
  onCheckedChange,
  disabled = false,
  title,
  hint,
}: {
  id: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  title: string;
  hint: string;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-3', disabled && 'opacity-50')}>
      <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5">
        <span className="text-sm leading-tight">{title}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </label>
      <div className="flex h-5 shrink-0 items-center">
        <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
      </div>
    </div>
  );
}
