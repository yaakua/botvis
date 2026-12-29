import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import * as Haptics from "expo-haptics";
import { Pressable, View } from "react-native";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { DrawerSafeHorizontalScrollView } from "./PhoneDrawerHorizontalScrollGuard";
import { useBotvisMobileText } from "./i18n";
import { isInternalBotvisChatProject } from "./projectIdentity";

export interface DraftProjectQuickSwitchBarProps {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selectedProject: EnvironmentProject | null;
  readonly scratchWorkspaceRoot?: string | null | undefined;
  readonly disabled?: boolean | undefined;
  readonly onSelectProject: (project: EnvironmentProject) => void;
  readonly onOpenFullPicker: () => void;
}

export function DraftProjectQuickSwitchBar(props: DraftProjectQuickSwitchBarProps) {
  const t = useBotvisMobileText();

  const seenKeys = new Set<string>();
  const realProjects: EnvironmentProject[] = [];
  for (const project of props.projects) {
    if (isScratchProject(project, props.scratchWorkspaceRoot)) continue;
    if (
      isInternalBotvisChatProject({
        id: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
      })
    ) {
      continue;
    }
    const key = scopedProjectKey(project.environmentId, project.id);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    realProjects.push(project);
  }

  if (realProjects.length < 2) {
    return null;
  }

  const selectedKey = props.selectedProject
    ? scopedProjectKey(props.selectedProject.environmentId, props.selectedProject.id)
    : null;

  const selectedIsReal =
    selectedKey !== null &&
    realProjects.some(
      (project) => scopedProjectKey(project.environmentId, project.id) === selectedKey,
    );

  const orderedProjects = selectedIsReal
    ? [
        ...realProjects.filter(
          (project) => scopedProjectKey(project.environmentId, project.id) === selectedKey,
        ),
        ...realProjects.filter(
          (project) => scopedProjectKey(project.environmentId, project.id) !== selectedKey,
        ),
      ]
    : realProjects;

  return (
    <View className="pb-1.5">
      <DrawerSafeHorizontalScrollView
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 6,
        }}
      >
        <Text textRole="caption" className="pr-0.5 font-t3-medium text-foreground-muted">
          {t("Project:", "项目:")}
        </Text>

        {orderedProjects.map((project) => {
          const projectKey = scopedProjectKey(project.environmentId, project.id);
          const selected = projectKey === selectedKey;
          return (
            <Pressable
              key={projectKey}
              accessibilityRole="button"
              accessibilityLabel={
                selected
                  ? t("Selected project {name}", "已选项目 {name}").replace("{name}", project.title)
                  : t("Switch to project {name}", "切换到项目 {name}").replace(
                      "{name}",
                      project.title,
                    )
              }
              accessibilityState={{ selected, disabled: Boolean(props.disabled) }}
              disabled={props.disabled}
              onPress={() => {
                if (selected || props.disabled) return;
                void Haptics.selectionAsync();
                props.onSelectProject(project);
              }}
              className={cn(
                "min-h-8 flex-row items-center gap-1.5 rounded-full border px-2.5 py-1 active:opacity-75",
                selected ? "border-primary bg-primary" : "border-border-subtle bg-subtle",
                props.disabled && "opacity-45",
              )}
            >
              {selected ? (
                <SymbolView
                  name="checkmark"
                  size={12}
                  tintColorClassName="accent-primary-foreground"
                />
              ) : (
                <ProjectFavicon
                  environmentId={project.environmentId}
                  size={14}
                  projectTitle={project.title}
                  workspaceRoot={project.workspaceRoot}
                  faviconPath={project.faviconPath}
                  projectIcon={project.projectIcon}
                />
              )}
              <Text
                textRole="caption"
                numberOfLines={1}
                className={cn(
                  "max-w-[140px] font-t3-medium",
                  selected ? "text-primary-foreground" : "text-foreground",
                )}
              >
                {project.title}
              </Text>
            </Pressable>
          );
        })}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("All projects ({count})", "全部项目 ({count})").replace(
            "{count}",
            String(realProjects.length),
          )}
          accessibilityState={{ disabled: Boolean(props.disabled) }}
          disabled={props.disabled}
          onPress={() => {
            if (props.disabled) return;
            void Haptics.selectionAsync();
            props.onOpenFullPicker();
          }}
          className={cn(
            "min-h-8 flex-row items-center gap-1 rounded-full border border-border-subtle bg-card px-2.5 py-1 active:opacity-75",
            props.disabled && "opacity-45",
          )}
        >
          <Text textRole="caption" className="font-t3-medium text-foreground-muted">
            {t("All ({count})", "全部 ({count})").replace("{count}", String(realProjects.length))}
          </Text>
          <SymbolView name="chevron.down" size={10} tintColorClassName="accent-icon-muted" />
        </Pressable>
      </DrawerSafeHorizontalScrollView>
    </View>
  );
}
