import { Lock } from 'lucide-react';
import { ui } from '@nodus/contracts';

import { useProjectsList } from '../../../../shared/api/projects-list.js';

/**
 * Короткая подсказка под выбором проекта в форме письма (BIZ-06.1):
 * появляется только если выбран секретный проект (`visibility === 'secret'`),
 * предупреждая о строгом требовании состава участников.
 */
export function SecretProjectHint({ projectId }: { projectId: string | null | undefined }) {
  const { data } = useProjectsList();
  if (!projectId) return null;
  const project = data?.items.find((p) => p.id === projectId);
  if (project?.visibility !== 'secret') return null;
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Lock className="size-3 shrink-0" strokeWidth={1.75} />
      <span>{ui.letters.confidential.secretProjectHint}</span>
    </p>
  );
}
