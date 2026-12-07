import { useMemo, useState } from "react";
import { BOTVIS_HTTP_ROUTES, type ProjectInstance } from "@botvis/contracts";

import { ProjectFavicon, type ProjectFaviconProject } from "~/components/ProjectFavicon";
import { ProjectMonogram } from "~/components/ProjectMonogram";
import { cn } from "~/lib/utils";
import { deriveProjectIdentity } from "~/projectIdentity";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironment } from "~/state/environments";

import { useBotvisApi } from "../context/BotvisContext.tsx";
import { normalizeProjectRootPath, selectCoreProjectTags } from "./projectIdentity.logic.ts";

export interface BotvisProjectIconTarget {
  readonly name: string;
  readonly realPath?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly logoRef?: string | null | undefined;
  readonly userLogoRef?: string | null | undefined;
  readonly logoArtifactId?: string | null | undefined;
}

export function BotvisProjectIcon({
  project,
  className = "size-3.5 shrink-0",
}: {
  readonly project: BotvisProjectIconTarget;
  readonly className?: string;
}) {
  const api = useBotvisApi();
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentProjects = useProjects();
  const [artifactFailedId, setArtifactFailedId] = useState<string | null>(null);
  const [remoteLogoFailedUrl, setRemoteLogoFailedUrl] = useState<string | null>(null);

  const matchedEnvProject = useMemo<ProjectFaviconProject | null>(() => {
    const realKey = normalizeProjectRootPath(project.realPath);
    const rootKey = normalizeProjectRootPath(project.workspaceRoot);
    for (const envProject of environmentProjects) {
      const envKey = normalizeProjectRootPath(envProject.workspaceRoot);
      if (envKey && (envKey === realKey || envKey === rootKey)) {
        return envProject;
      }
    }
    return null;
  }, [environmentProjects, project.realPath, project.workspaceRoot]);

  const artifactId = project.logoArtifactId?.trim() || null;
  const shouldPreferArtifact =
    artifactId !== null &&
    artifactFailedId !== artifactId &&
    !project.userLogoRef &&
    !matchedEnvProject?.projectIcon;

  if (shouldPreferArtifact) {
    const artifactUrl = `${api.baseUrl}${BOTVIS_HTTP_ROUTES.artifactById.replace(
      ":artifactId",
      encodeURIComponent(artifactId),
    )}`;
    return (
      <img
        src={artifactUrl}
        alt=""
        className={cn("rounded-[25%] object-contain", className)}
        onError={() => setArtifactFailedId(artifactId)}
      />
    );
  }

  const effectiveLogoRef = (project.userLogoRef ?? project.logoRef)?.trim() || null;
  if (
    effectiveLogoRef &&
    (effectiveLogoRef.startsWith("http://") || effectiveLogoRef.startsWith("https://")) &&
    remoteLogoFailedUrl !== effectiveLogoRef
  ) {
    return (
      <img
        src={effectiveLogoRef}
        alt=""
        className={cn("rounded-[25%] object-contain", className)}
        onError={() => setRemoteLogoFailedUrl(effectiveLogoRef)}
      />
    );
  }

  if (matchedEnvProject) {
    const resolvedFaviconPath =
      project.userLogoRef ?? matchedEnvProject.faviconPath ?? project.logoRef ?? null;
    return (
      <ProjectFavicon
        project={{ ...matchedEnvProject, faviconPath: resolvedFaviconPath }}
        className={className}
      />
    );
  }

  const rootPath = project.realPath || project.workspaceRoot;
  if (primaryEnvironment && rootPath) {
    return (
      <ProjectFavicon
        project={{
          environmentId: primaryEnvironment.environmentId,
          workspaceRoot: rootPath,
          title: project.name,
          faviconPath: project.userLogoRef ?? project.logoRef ?? null,
          projectIcon: null,
        }}
        className={className}
      />
    );
  }

  const identity = deriveProjectIdentity(project.name);
  return <ProjectMonogram text={identity.monogram} color={identity.color} className={className} />;
}

export function BotvisProjectTags({
  project,
  maxTags = 3,
  className,
  tagClassName,
}: {
  readonly project: Pick<ProjectInstance, "kind" | "derivedTags" | "userTags">;
  readonly maxTags?: number;
  readonly className?: string;
  readonly tagClassName?: string;
}) {
  const tags = selectCoreProjectTags(project, maxTags);
  if (tags.length === 0) return null;

  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-1", className)}>
      {tags.map((tag) => (
        <span
          key={tag}
          className={cn(
            "rounded bg-muted px-1.5 py-0.5 text-[10px] leading-none font-medium text-muted-foreground",
            tagClassName,
          )}
        >
          {tag}
        </span>
      ))}
    </span>
  );
}

export function BotvisProjectIdentity({
  project,
  maxTags = 2,
  prefix = "",
  iconClassName = "size-3.5 shrink-0",
  nameClassName,
  className,
}: {
  readonly project: ProjectInstance;
  readonly maxTags?: number;
  readonly prefix?: string;
  readonly iconClassName?: string;
  readonly nameClassName?: string;
  readonly className?: string;
}) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <BotvisProjectIcon project={project} className={iconClassName} />
      <span className={cn("truncate text-foreground", nameClassName)}>
        {prefix ? `${prefix}${project.name}` : project.name}
      </span>
      <BotvisProjectTags project={project} maxTags={maxTags} />
    </span>
  );
}
