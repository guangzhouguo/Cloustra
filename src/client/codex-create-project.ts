import type { CodexSidebarProject } from '../shared/codex-sidebar';
import type { WorkspaceProject } from '../shared/codex-workspace';

/** Sidebar identities may be legacy aliases; native creation requires a native ID. */
export function resolveCreateProject(target: Pick<CodexSidebarProject, 'id' | 'rootPaths'>, projects: WorkspaceProject[]): WorkspaceProject {
  const exact = projects.find(project => project.id === target.id);
  if (exact) return exact;
  const roots = new Set(target.rootPaths);
  const matches = projects.filter(project => roots.size > 0 && project.roots.length === roots.size && project.roots.every(root => roots.has(root.path)));
  if (matches.length === 1) return matches[0];
  throw new Error('此项目尚未同步，请刷新项目列表后重试。');
}
