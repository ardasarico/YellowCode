import { foldersUp } from "../trust/folder.ts"

// A session's project: the nearest folder up with a .git, or its own folder. Git is not asked, since a repository's
// core.worktree can name any folder. "/" as home: a home folder that is a repository counts as one here.
export const projectOf = (cwd: string): string => foldersUp(cwd, "/").at(-1) ?? cwd

// Two sessions share a project when either folder holds the other.
export const sameProject = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
