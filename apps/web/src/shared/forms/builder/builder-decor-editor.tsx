import { useState } from 'react';
import type { FormDecor } from '@nodus/contracts';
import { FORM_LAYOUT_LIMITS, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { X } from 'lucide-react';

import type { ElementActions } from './builder-element.js';

const b = ui.forms.builder;

/** Оформление правится на месте: заголовок, пояснение или отступ. */
export function DecorEditor<X>({
  decor,
  readOnly,
  actions,
}: {
  decor: FormDecor;
  readOnly: boolean;
  actions: ElementActions<X>;
}) {
  const [focused, setFocused] = useState(false);
  const empty = decor.kind !== 'gap' && decor.text.trim().length === 0;
  return (
    <div className="flex min-w-0 items-start gap-1">
      <div className="min-w-0 flex-1">
        {decor.kind === 'gap' ? (
          <div className="flex h-6 items-center justify-center rounded-md bg-muted/60 text-label-xs text-muted-foreground">
            {b.decor.gap}
          </div>
        ) : decor.kind === 'page_break' ? (
          <div className="flex items-center gap-2 py-1">
            <span aria-hidden className="h-px flex-1 border-t border-dashed border-border" />
            <input
              value={decor.text}
              maxLength={FORM_LAYOUT_LIMITS.heading}
              readOnly={readOnly}
              placeholder={ui.projectScheme.forms.pageBreakPlaceholder}
              aria-label={b.decor.page_break}
              className="min-w-0 bg-transparent text-center text-xs font-medium text-foreground outline-none placeholder:text-muted-foreground"
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onChange={(event) => actions.patchDecor(decor.id, event.target.value)}
            />
            <span aria-hidden className="h-px flex-1 border-t border-dashed border-border" />
          </div>
        ) : decor.kind === 'heading' ? (
          <input
            value={decor.text}
            maxLength={FORM_LAYOUT_LIMITS.heading}
            readOnly={readOnly}
            placeholder={b.headingPlaceholder}
            aria-label={b.decor.heading}
            className="w-full min-w-0 bg-transparent pt-1 text-sm font-medium text-foreground outline-none placeholder:text-muted-foreground"
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(event) => actions.patchDecor(decor.id, event.target.value)}
          />
        ) : (
          <textarea
            value={decor.text}
            maxLength={FORM_LAYOUT_LIMITS.note}
            readOnly={readOnly}
            rows={1}
            placeholder={b.notePlaceholder}
            aria-label={b.decor.note}
            className="field-sizing-content block min-h-5 w-full min-w-0 resize-none bg-transparent text-xs text-muted-foreground outline-none placeholder:text-muted-foreground/70"
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(event) => actions.patchDecor(decor.id, event.target.value)}
          />
        )}
        {empty && !focused ? <p className="pt-0.5 text-xs text-danger">{b.decorEmpty}</p> : null}
      </div>
      {readOnly ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-muted-foreground opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100"
          aria-label={`${b.remove}: ${b.decor[decor.kind]}`}
          title={b.remove}
          onClick={() => actions.remove(decor.id)}
        >
          <X className="size-3.5" strokeWidth={1.75} />
        </Button>
      )}
    </div>
  );
}
