import { useContext } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { ui } from '@nodus/contracts';

import { useProjectsList } from '../../../../shared/api/projects-list.js';

/** Внутренняя проверка видимости проекта — монтируется только при выбранном проекте и активном QueryClient. */
function SecretProjectHintInner({ projectId }: { projectId: string }) {
  const { data } = useProjectsList();
  const project = data?.items.find((p) => p.id === projectId);
  if (project?.visibility !== 'secret') return null;
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Lock className="size-3 shrink-0" strokeWidth={1.75} />
      <span>{ui.letters.confidential.secretProjectHint}</span>
    </p>
  );
}

/** Определяет закрытость выбранного проекта по свежему списку проектов с фолбэком на проект карточки (#2038). */
export function isSecretLetterProject(
  projectId: string | null | undefined,
  projects: readonly { id: string; visibility: string }[] | undefined,
  fallback?: { id: string; visibility?: string } | null,
): boolean {
  if (!projectId) return false;
  const listed = projects?.find((p) => p.id === projectId)?.visibility;
  const fallbackVis = fallback?.id === projectId ? fallback.visibility : undefined;
  return (listed ?? fallbackVis) === 'secret';
}

/**
 * Короткая подсказка под выбором проекта в форме письма (BIZ-06.1, #2038):
 * появляется только если выбран секретный проект (`visibility === 'secret'`),
 * предупреждая об автоматической конфиденциальности и требовании состава участников.
 */
export function SecretProjectHint({ projectId }: { projectId: string | null | undefined }) {
  const queryClient = useContext(QueryClientContext);
  if (!projectId || !queryClient) return null;
  return <SecretProjectHintInner projectId={projectId} />;
}
