import { ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { ui } from '@nodus/contracts';

const strings = ui.assistant;

/**
 * Размышления модели — СКРЫТЫЙ блок с шевроном (требование владельца
 * 17.11.2026): по умолчанию свёрнут, чтобы не мешать читать ответ; при
 * желании сотрудник раскрывает и видит «полутоны» решения. Живёт ВНУТРИ
 * хода работы, над пузырём — служебная строка, не ответ.
 */
export function AssistantReasoning({
  reasoning,
  streaming,
}: {
  reasoning: string;
  streaming: boolean;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  // Раскрытые размышления следуют за потоком, пока сотрудник не закрыл блок.
  useEffect(() => {
    const el = ref.current?.querySelector('[data-reasoning-body]');
    if (el && ref.current?.open) el.scrollTop = el.scrollHeight;
  }, [reasoning]);
  return (
    <details ref={ref} className="group rounded-lg bg-muted/40 px-2 py-1">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-label text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-3 shrink-0 transition-transform group-open:rotate-90" />
        {strings.reasoningTitle}
        {streaming ? <span className="text-badge opacity-70">•</span> : null}
      </summary>
      <div
        data-reasoning-body
        className="mt-1 max-h-56 overflow-y-auto whitespace-pre-wrap px-4 text-badge leading-relaxed text-muted-foreground"
      >
        {reasoning}
      </div>
    </details>
  );
}
