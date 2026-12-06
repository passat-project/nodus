import { ui } from '@nodus/contracts';

import { RichTextEditor } from '../../../rich-text/rich-text-editor.js';
import { RichTextView } from '../../../rich-text/rich-text-view.js';

/** «Итог»: визуальный редактор расширенного Markdown; префилл — последняя ревизия (#720). */
export function ResultSection({
  value,
  onChange,
  disabled,
  autoFocus,
}: {
  value: string;
  onChange: (text: string) => void;
  disabled: boolean;
  autoFocus?: boolean;
}) {
  if (disabled) {
    return (
      <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
        {value ? (
          <RichTextView markdown={value} density="card" />
        ) : (
          <span className="text-sm text-muted-foreground">{ui.common.notSet}</span>
        )}
      </div>
    );
  }
  return (
    <RichTextEditor
      autoFocus={autoFocus}
      value={value}
      maxLength={5000}
      onChange={onChange}
      placeholder={ui.tasks.window.resultPlaceholder}
      ariaLabel={ui.tasks.window.resultLabel}
      minHeightClass="min-h-20"
    />
  );
}
