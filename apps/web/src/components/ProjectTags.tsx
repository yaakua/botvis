import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { cn } from "~/lib/utils";

const IGNORED_TAGS = new Set(["unknown", "none", "null", "undefined", "git", "workspace"]);

export type ProjectTagsProject = Pick<EnvironmentProject, "userTags" | "derivedTags">;

export function selectDisplayProjectTags(
  project: ProjectTagsProject,
  maxTags = 3,
): ReadonlyArray<string> {
  if (maxTags <= 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  const add = (raw: string, allowGeneric: boolean) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!allowGeneric && IGNORED_TAGS.has(key)) return;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(trimmed);
  };
  for (const tag of project.userTags ?? []) {
    add(tag, true);
    if (result.length >= maxTags) return result;
  }
  for (const tag of project.derivedTags ?? []) {
    add(tag, false);
    if (result.length >= maxTags) return result;
  }
  return result;
}

export function ProjectTags({
  project,
  maxTags = 3,
  className,
  tagClassName,
}: {
  readonly project: ProjectTagsProject;
  readonly maxTags?: number;
  readonly className?: string;
  readonly tagClassName?: string;
}) {
  const tags = selectDisplayProjectTags(project, maxTags);
  if (tags.length === 0) return null;

  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-1", className)}>
      {tags.map((tag) => (
        <span
          key={tag}
          className={cn(
            "rounded bg-muted px-1.5 py-0.5 text-3xs leading-none font-medium text-muted-foreground",
            tagClassName,
          )}
        >
          {tag}
        </span>
      ))}
    </span>
  );
}
