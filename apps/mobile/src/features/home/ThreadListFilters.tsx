import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView } from "react-native";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Chip } from "../../components/ui/Chip";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type {
  HomeListFilterMenuEnvironment,
  HomeListFilterMenuProject,
} from "./home-list-filter-menu";
import { ProjectFilterSheet } from "./ProjectFilterSheet";
import { BOT_SESSIONS_FILTER_KEY, type BotFilterOptionSummary } from "./projectFilterSheet.logic";
import { useBotvisMobileText } from "../botvis/i18n";

export function ThreadListFilters(props: {
  readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
  readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
  readonly botSummary?: BotFilterOptionSummary | undefined;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
  readonly onProjectChange: (projectKey: string | null) => void;
  readonly onNewThreadInProject?: ((project: EnvironmentProject) => void) | undefined;
  readonly hideProjectChip?: boolean | undefined;
  /** List padding the scroller bleeds through so pills start where row content does. */
  readonly gutter: number;
}) {
  const gt = useGT();
  const t = useBotvisMobileText();
  const { themeAppearance } = useAppearancePreferences();
  const [projectSheetOpen, setProjectSheetOpen] = useState(false);
  const selectedEnvironment = props.environments.find(
    (environment) => environment.environmentId === props.selectedEnvironmentId,
  );
  const isBotScopeSelected = props.selectedProjectKey === BOT_SESSIONS_FILTER_KEY;
  const selectedProject = isBotScopeSelected
    ? undefined
    : props.projects.find((project) => project.key === props.selectedProjectKey);
  const selectedProjectIcon =
    selectedProject?.representative && !selectedProject.isScratch ? (
      <ProjectFavicon
        environmentId={selectedProject.representative.environmentId}
        faviconPath={selectedProject.representative.faviconPath}
        projectIcon={selectedProject.representative.projectIcon}
        size={15}
        projectTitle={selectedProject.label}
        workspaceRoot={selectedProject.representative.workspaceRoot}
      />
    ) : undefined;
  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ marginHorizontal: -props.gutter, overflow: "visible" }}
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 2, paddingBottom: 10, gap: 8 }}
      >
        <ListFilterMenu
          label={selectedEnvironment?.label ?? gt("All environments")}
          accessibilityLabel={gt("Filter threads by environment")}
          active={selectedEnvironment !== undefined}
          actions={[
            {
              id: "all",
              title: gt("All environments"),
              state: props.selectedEnvironmentId === null ? "on" : "off",
            },
            ...props.environments.map((environment) => ({
              id: JSON.stringify(environment.environmentId),
              title: environment.label,
              state:
                environment.environmentId === props.selectedEnvironmentId
                  ? ("on" as const)
                  : ("off" as const),
            })),
          ]}
          onSelect={(id) => {
            if (id === "all") props.onEnvironmentChange(null);
            else {
              const environment = props.environments.find(
                (candidate) => JSON.stringify(candidate.environmentId) === id,
              );
              if (environment) props.onEnvironmentChange(environment.environmentId);
            }
          }}
        />
        {props.hideProjectChip ? null : (
          <Chip
            label={
              isBotScopeSelected
                ? t("Bot Sessions", "Bot 会话")
                : (selectedProject?.label ?? t("Projects & Bots", "项目 / Bot"))
            }
            accessibilityLabel={gt("Filter threads by project")}
            selected={isBotScopeSelected || selectedProject !== undefined}
            leading={selectedProjectIcon}
            icon={isBotScopeSelected ? "robot" : selectedProject?.isScratch ? "folder" : undefined}
            trailingIcon="chevron.down"
            glass
            colorScheme={themeAppearance}
            onPress={() => {
              void Haptics.selectionAsync().catch(() => {});
              setProjectSheetOpen(true);
            }}
          />
        )}
        {props.selectedEnvironmentId !== null ||
        (!props.hideProjectChip && props.selectedProjectKey !== null) ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Reset thread filters")}
            className="h-8 w-8 items-center justify-center"
            onPress={() => {
              props.onEnvironmentChange(null);
              props.onProjectChange(null);
            }}
          >
            <SymbolView name="xmark.circle.fill" size={18} tintColorClassName="accent-icon-muted" />
          </Pressable>
        ) : null}
      </ScrollView>
      <ProjectFilterSheet
        visible={projectSheetOpen}
        projects={props.projects}
        botSummary={props.botSummary}
        selectedProjectKey={props.selectedProjectKey}
        onSelect={props.onProjectChange}
        onNewThreadInProject={props.onNewThreadInProject}
        onClose={() => setProjectSheetOpen(false)}
      />
    </>
  );
}
