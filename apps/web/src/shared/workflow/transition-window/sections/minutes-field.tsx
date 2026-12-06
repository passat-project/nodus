import { ui } from '@nodus/contracts';

import { DurationInput } from '../../../ui/duration-input.js';

/**
 * «Плановое время» в окне перехода (#380/#994/#1265): умный ввод длительности
 * с живой подсказкой, пресетами и выбором единиц. Enter/blur — применить,
 * Esc — вернуть прежнее; неверный ввод не теряется и показывает причину
 * в зарезервированной строке под полем.
 */
export function MinutesField({
  value,
  editable,
  onChange,
}: {
  value: number | null;
  editable: boolean;
  onChange: (minutes: number | null) => void;
}) {
  return (
    <DurationInput
      value={value}
      readOnly={!editable}
      onCommit={onChange}
      ariaLabel={ui.tasks.plannedTime}
      placeholder={ui.tasks.plannedPlaceholder}
      errorPlacement="reserved"
      className="h-8 w-40 text-sm"
    />
  );
}
