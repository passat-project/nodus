import { ui, type VacationAdjust } from '@nodus/contracts';

import { formatAbsencePeriod } from '../../../shared/absences/absence-text.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../../shared/ui/segmented-control.js';
import {
  effectiveVacationAdjust,
  type AbsenceFormState,
  type SickVacationOverlap,
} from '../lib/absence-form.js';

/**
 * Больничный приходится на отпуск (#1097, ст. 171 ТК РБ): окно спрашивает,
 * что сделать с отпуском, и сразу говорит, чем обернётся выбор. Предлагаются
 * только выполнимые варианты: продлить нельзя, пока не известен конец
 * болезни; «перенести остаток» — только если отпуск уже начался.
 */
export function AbsenceOverlapBlock({
  overlap,
  form,
  today,
  onChange,
}: {
  overlap: SickVacationOverlap;
  form: AbsenceFormState;
  today: string;
  onChange: (adjust: VacationAdjust) => void;
}) {
  const { vacation, days, canCut } = overlap;
  const value = effectiveVacationAdjust(form, overlap);
  const options: { value: VacationAdjust; label: string }[] = overlap.canAdjust
    ? [
        ...(form.openEnd ? [] : [{ value: 'extend' as const, label: ui.absences.overlapExtend }]),
        ...(canCut ? [{ value: 'cut' as const, label: ui.absences.overlapCut }] : []),
        { value: 'none', label: ui.absences.overlapKeep },
      ]
    : [{ value: 'none', label: ui.absences.overlapKeep }];
  const consequence =
    value === 'extend'
      ? ui.absences.overlapExtendHint(days)
      : value === 'cut'
        ? ui.absences.overlapCutHint
        : ui.absences.overlapKeepHint;
  return (
    <section
      data-absence-overlap
      aria-label={ui.absences.overlapTitle}
      className="flex flex-col gap-2 rounded-lg bg-muted p-3"
    >
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-medium text-foreground">{ui.absences.overlapTitle}</h3>
        <p className="text-xs text-muted-foreground">
          {ui.absences.overlapText(
            formatAbsencePeriod(vacation.startDate, vacation.endDate, today),
            days,
          )}
        </p>
      </div>
      {options.length > 1 ? (
        <SegmentedControl
          value={value}
          options={options}
          onChange={onChange}
          ariaLabel={ui.absences.overlapTitle}
          activeClassName={SEGMENTED_ACTIVE_TONAL}
          layout="grid"
        />
      ) : null}
      <p className="text-xs text-secondary-foreground">
        {consequence}
        {form.openEnd ? ` ${ui.absences.overlapExtendNeedsEnd}.` : null}
        {/* Сервер сдвигает ВСЕ отпуска под больничным — говорим об этом сразу. */}
        {overlap.others > 0 ? ` ${ui.absences.overlapOthers(overlap.others)}.` : null}
        {overlap.canAdjust ? null : ` ${ui.absences.overlapHrOnly}.`}
      </p>
    </section>
  );
}
