import { OpenPhoneSessions } from "../botvis/phoneSessionDrawer.context";
import { memo, use, type ReactNode } from "react";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import { AppText as Text } from "../../components/ui/AppText";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { useEnvironments } from "../../state/environments";
import { cancelOpeningEnvironmentThread } from "../../state/threads";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";
import {
  buildThreadHeaderActions,
  buildThreadHeaderIosSubtitle,
  buildThreadHeaderMoreMenu,
  resolveEnvironmentConnectionDotClass,
} from "./threadHeader.logic";

function ThreadHeaderTitleContent(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly environmentLabel?: string | null;
  readonly connectionState?: string | null;
}) {
  const { scale } = useAndroidControlSizing();
  const envLabel = props.environmentLabel?.trim() ?? "";
  const contextSubtitle = props.subtitle.trim();
  const hasSecondRow = envLabel.length > 0 || contextSubtitle.length > 0;

  return (
    <View className="min-w-0 justify-center">
      <Text
        textRole="title"
        numberOfLines={1}
        ellipsizeMode="tail"
        className="text-header-foreground"
      >
        {props.title}
      </Text>
      {hasSecondRow ? (
        <View className="mt-0.5 min-w-0 flex-row items-center gap-1.5">
          {envLabel.length > 0 ? (
            <View className="max-w-[62%] shrink-0 flex-row items-center gap-1 rounded-full border border-border-subtle bg-subtle px-1.5 py-[1px]">
              <View
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  resolveEnvironmentConnectionDotClass(props.connectionState),
                )}
              />
              <Text
                allowFontScaling={false}
                numberOfLines={1}
                ellipsizeMode="tail"
                className="shrink font-t3-medium text-foreground-secondary"
                style={{ fontSize: 11 * scale, lineHeight: Math.round(14 * scale) }}
              >
                {envLabel}
              </Text>
            </View>
          ) : null}
          {contextSubtitle.length > 0 ? (
            <Text
              textRole="label"
              numberOfLines={1}
              ellipsizeMode="tail"
              className="min-w-0 flex-1 text-foreground-muted"
            >
              {contextSubtitle}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export const ThreadHeader = memo(function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly environmentLabel?: string | null;
  readonly connectionState?: string | null;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly appAvatar?: ReactNode;
  readonly botMode?: boolean | undefined;
  readonly onCreateNewBotConversation?: (() => void) | undefined;
  readonly creatingNewBotConversation?: boolean | undefined;
  readonly onOpenBotConversations?: (() => void) | undefined;
  readonly botConversationsOpen?: boolean | undefined;
  readonly onCreateNewProjectSession?: (() => void) | undefined;
  readonly onOpenProjectSessions?: (() => void) | undefined;
  readonly projectSessionsOpen?: boolean | undefined;
  readonly onComposeOverride?: (() => void) | undefined;
}) {
  const gt = useGT();
  const openSessions = use(OpenPhoneSessions);
  const { environments } = useEnvironments();
  const enabledEnvironmentCount = environments.filter((env) => env.entry.enabled).length;
  const hideRoutinePhoneHostPill =
    Boolean(openSessions) && props.connectionState === "connected" && enabledEnvironmentCount <= 1;
  const effectiveEnvironmentLabel = hideRoutinePhoneHostPill ? null : props.environmentLabel;
  const history = props.onOpenBotConversations ?? props.onOpenProjectSessions;
  const m = useMessages();
  const navigateBack = useWorkspaceBackNavigation();
  const goBack = () => {
    cancelOpeningEnvironmentThread();
    navigateBack();
  };
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;

  const actions: AppBarAction[] = buildThreadHeaderActions({
    botMode: props.botMode,
    botSessionsLabel: gt("Conversations"),
    newBotConversationLabel: gt("New conversation"),
    projectSessionsLabel: gt("Project sessions"),
    newProjectSessionLabel: gt("New session"),
    botConversationsOpen: props.botConversationsOpen,
    projectSessionsOpen: props.projectSessionsOpen,
    creatingNewBotConversation: props.creatingNewBotConversation,
    onCreateNewBotConversation: props.onCreateNewBotConversation,
    onOpenBotConversations: props.onOpenBotConversations,
    onCreateNewProjectSession: props.draft ? undefined : props.onCreateNewProjectSession,
    onOpenProjectSessions: props.onOpenProjectSessions,
  });

  const moreMenu =
    props.botMode || Boolean(openSessions)
      ? null
      : buildThreadHeaderMoreMenu({
          title: gt("More actions"),
          hasThreadCwd: props.hasThreadCwd,
          filesVisible,
          canOpenFiles: props.gitControls.canOpenFiles,
          openFilesLabel: gt("Open files"),
          closeFilesLabel: gt("Close files"),
          onToggleFiles: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
          gitMenu,
          terminalMenu,
        });

  const menus: AppBarMenu[] = moreMenu ? [moreMenu] : [];
  const iosSubtitle = buildThreadHeaderIosSubtitle({
    environmentLabel: effectiveEnvironmentLabel,
    subtitle: props.subtitle,
  });

  return (
    <AppBar
      title={props.title}
      useNativeTitleContent={Boolean(props.appAvatar)}
      optionsVersion={props.appAvatar ? [props.appAvatar, iosSubtitle] : undefined}
      titleContent={
        <View className="min-w-0 flex-row items-center gap-1">
          {props.appAvatar}
          <Pressable
            disabled={!history}
            onPress={history}
            accessibilityRole="button"
            className="min-h-11 min-w-0 flex-1 justify-center"
          >
            <ThreadHeaderTitleContent
              title={props.title}
              subtitle={props.subtitle}
              environmentLabel={effectiveEnvironmentLabel}
              connectionState={props.connectionState}
            />
          </Pressable>
        </View>
      }
      subtitle={iosSubtitle}
      onBackToList={openSessions ? undefined : goBack}
      leadingAction={
        openSessions
          ? { accessibilityLabel: gt("Sessions"), icon: "line.3.horizontal", onPress: openSessions }
          : undefined
      }
      replaceBack={!!openSessions}
      onCompose={
        props.draft || props.botMode ? undefined : (props.onComposeOverride ?? startNewTask)
      }
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt("Return to chat"),
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
});
