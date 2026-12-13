import { ui, type RecurrenceFrequency } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Switch } from '@nodus/ui/components/switch';
import { Textarea } from '@nodus/ui/components/textarea';

import { FormGrid, type FormGridItem } from '../../../../shared/forms/form-grid.js';
import { DateTimePicker } from '../../../../shared/ui/date-time-picker.js';
import { PeoplePicker } from '../../../../shared/ui/people-picker.js';
import { BookingConflictBanner } from './booking-conflict-banner.js';
import {
  ANY_IN_TYPE_PREFIX,
  LINKED_ANY,
  RECURRENCE_NONE,
  type BookingFormController,
} from './use-booking-form.js';

/** Поля диалога «Забронировать / Взять ресурс» (вынесены по I5). */
export function BookingFormFields({
  form,
  holderLabel,
  formItems,
}: {
  form: BookingFormController;
  holderLabel: string;
  formItems: readonly FormGridItem[];
}) {
  const t = ui.calendar.bookingDialog;
  const { draft, patch } = form;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-x-hidden overflow-y-auto pr-1">
      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium text-foreground">{t.resourceLabel}</label>
        <Select value={draft.selectionKey} onValueChange={form.selectResource}>
          <SelectTrigger className="h-8 w-full">
            <SelectValue placeholder={t.resourcePlaceholder} />
          </SelectTrigger>
          <SelectContent position="popper">
            {form.isEdit &&
            form.bookingResourceOption &&
            !form.bookableTypes.some((type) => type.id === form.bookingResourceOption!.typeId) ? (
              <SelectGroup>
                <SelectItem value={form.bookingResourceOption.id}>
                  {form.bookingResourceOption.name}
                </SelectItem>
              </SelectGroup>
            ) : null}
            {form.bookableTypes
              .filter((type) => !form.isEdit || type.id === form.bookingTypeId)
              .map((type) => {
                const items = form.availableResources.filter((r) => r.typeId === type.id);
                const fallbackCurrent =
                  form.isEdit && form.bookingResourceOption?.typeId === type.id
                    ? form.bookingResourceOption
                    : null;
                if (items.length === 0 && !fallbackCurrent) return null;
                return (
                  <SelectGroup key={type.id}>
                    <SelectLabel>{type.name}</SelectLabel>
                    {!form.isEdit && items.length > 1 ? (
                      <SelectItem value={`${ANY_IN_TYPE_PREFIX}${type.id}`}>
                        {t.anyFreeOption(type.name)}
                      </SelectItem>
                    ) : null}
                    {fallbackCurrent ? (
                      <SelectItem value={fallbackCurrent.id}>{fallbackCurrent.name}</SelectItem>
                    ) : null}
                    {items.map((res) => (
                      <SelectItem key={res.id} value={res.id}>
                        {res.name}
                        {res.subtitle ? ` · ${res.subtitle}` : ''}
                        {res.quantity > 1
                          ? ` (${ui.calendar.resources.availableOf(res.availableNow, res.quantity)})`
                          : ''}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                );
              })}
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-foreground">{t.startsAtLabel}</label>
          <DateTimePicker
            value={draft.startsAt}
            onChange={(v) => patch({ startsAt: v })}
            ariaLabel={t.startsAtLabel}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-foreground">{t.endsAtLabel}</label>
          {form.effectiveOpenEnded ? (
            <div className="flex h-8 items-center rounded-lg border border-dashed border-border px-2.5 text-sm text-muted-foreground">
              {ui.calendar.resources.openEndedBadge}
            </div>
          ) : (
            <DateTimePicker
              value={draft.endsAt}
              onChange={(v) => patch({ endsAt: v })}
              ariaLabel={t.endsAtLabel}
            />
          )}
        </div>
      </div>

      {form.selectedType?.allowOpenEnded ? (
        <label className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm">
          <span>{t.openEndedToggle}</span>
          <Switch checked={draft.openEnded} onCheckedChange={(v) => patch({ openEnded: v })} />
        </label>
      ) : null}

      {!form.isEdit && !form.effectiveOpenEnded ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium text-foreground">{t.recurrenceLabel}</label>
            <Select
              value={draft.recurrenceFreq}
              onValueChange={(v) => patch({ recurrenceFreq: v as RecurrenceFrequency | 'none' })}
            >
              <SelectTrigger className="h-8 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value={RECURRENCE_NONE}>{t.recurrenceNone}</SelectItem>
                <SelectItem value="daily">{t.recurrenceDaily}</SelectItem>
                <SelectItem value="weekdays">{t.recurrenceWeekdays}</SelectItem>
                <SelectItem value="weekly">{t.recurrenceWeekly}</SelectItem>
                <SelectItem value="monthly">{t.recurrenceMonthly}</SelectItem>
                <SelectItem value="yearly">{t.recurrenceYearly}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {draft.recurrenceFreq !== RECURRENCE_NONE ? (
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-medium text-foreground">
                {t.recurrenceUntilLabel}
              </label>
              <DateTimePicker
                value={draft.recurrenceUntil}
                onChange={(v) => patch({ recurrenceUntil: v })}
                withTime={false}
                ariaLabel={t.recurrenceUntilLabel}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {form.linkedType ? (
        <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/20 p-3">
          {form.selectedType?.linkedResourceOptional ? (
            <label className="flex items-center justify-between text-sm font-medium">
              <span>{t.linkedToggleLabel(form.linkedType.name)}</span>
              <Switch
                checked={draft.withLinked}
                onCheckedChange={(v) => patch({ withLinked: v })}
              />
            </label>
          ) : null}
          {form.effectiveWithLinked ? (
            <Select
              value={draft.linkedResourceId}
              onValueChange={(v) => patch({ linkedResourceId: v })}
            >
              <SelectTrigger className="h-8 w-full bg-card">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value={LINKED_ANY}>{t.linkedAnyFree}</SelectItem>
                {form.linkedResources.map((lr) => (
                  <SelectItem key={lr.id} value={lr.id}>
                    {lr.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <p className="text-xs text-muted-foreground">{t.linkedDriveSelf}</p>
          )}
        </div>
      ) : null}

      {form.conflicts.length > 0 ? (
        <BookingConflictBanner
          conflicts={form.conflicts}
          suggestedSlots={form.suggestedSlots}
          canSkipSeries={!form.isEdit && draft.recurrenceFreq !== RECURRENCE_NONE}
          isSubmitting={form.isSubmitting}
          onPickSlot={form.pickSlot}
          onSkipAndSubmit={() => void form.submit('skip')}
        />
      ) : null}

      {form.canPickHolder && !form.isEdit ? (
        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-foreground">{t.holderLabel}</label>
          <PeoplePicker
            selectedIds={draft.holderUserId ? [draft.holderUserId] : []}
            ariaLabel={t.holderLabel}
            onToggle={(id) => patch({ holderUserId: id })}
          >
            <button
              type="button"
              className="flex h-8 w-full items-center justify-between rounded-lg border border-input bg-card px-2.5 text-left text-sm"
            >
              <span>{holderLabel}</span>
            </button>
          </PeoplePicker>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium text-foreground">{t.titleLabel}</label>
        <Input
          value={draft.title}
          onChange={(e) => patch({ title: e.target.value })}
          placeholder={t.titlePlaceholder}
          className="h-8 shrink-0"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium text-foreground">{t.commentLabel}</label>
        <Textarea
          value={draft.comment}
          onChange={(e) => patch({ comment: e.target.value })}
          placeholder={t.commentPlaceholder}
          rows={2}
        />
      </div>

      <label className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2">
        <span className="flex flex-col gap-0.5">
          <span className="text-sm font-medium text-foreground">{t.hideDetailsLabel}</span>
          <span className="text-xs text-muted-foreground">{t.hideDetailsHint}</span>
        </span>
        <Switch checked={draft.hideDetails} onCheckedChange={(v) => patch({ hideDetails: v })} />
      </label>

      {formItems.length > 0 ? (
        <div className="flex flex-col gap-2 pt-1">
          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {t.attributesSection}
          </span>
          <FormGrid items={formItems} />
        </div>
      ) : null}
    </div>
  );
}
