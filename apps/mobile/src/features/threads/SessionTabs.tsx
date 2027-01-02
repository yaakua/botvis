import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { sessionTabs, type SessionTab } from "@t3tools/client-runtime/state/session-tabs";
import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cancelOpeningEnvironmentThread, startOpeningEnvironmentThread } from "../../state/threads";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { useProject } from "../../state/entities";
import { BotvisMobileBotAvatar } from "../botvis/BotvisMobileBotAvatar";
import type { ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";

export function useMobileSessionTabs(input: {
  readonly thread: ScopedThreadRef | null;
  readonly owner: string;
  readonly title: string;
  readonly projectId?: ProjectId | undefined;
  readonly avatar?: string | null | undefined;
  readonly botId?: string | undefined;
  readonly conversationId?: string | null | undefined;
  readonly draftId?: string | null | undefined;
}) {
  const navigation = useNavigation();
  const tabs = useSyncExternalStore(sessionTabs.subscribe, sessionTabs.getSnapshot);
  const { thread, owner, title, projectId, avatar, botId, conversationId, draftId } = input;
  const environmentId = thread?.environmentId;
  const threadId = thread?.threadId;
  const current = useMemo((): SessionTab | null => {
    if (!environmentId || !threadId) return null;
    const ref = { environmentId, threadId, title, owner };
    return conversationId
      ? { ...ref, kind: "bot", avatar, botId: botId ?? "", conversationId }
      : { ...ref, kind: "project", ownerProjectId: projectId, draftId: draftId ?? null };
  }, [environmentId, threadId, title, owner, projectId, avatar, botId, conversationId, draftId]);
  useFocusEffect(
    useCallback(() => {
      if (current) sessionTabs.visit(current);
    }, [current]),
  );
  const open = (tab: SessionTab) => {
    if (!navigation.isFocused()) return;
    if (tab.kind === "project" && tab.draftId) {
      cancelOpeningEnvironmentThread();
      navigation.dispatch(StackActions.replace("Thread", { draft: { draftId: tab.draftId } }));
      return;
    }
    startOpeningEnvironmentThread(tab.environmentId, tab.threadId);
    navigation.dispatch(
      StackActions.replace("Thread", { environmentId: tab.environmentId, threadId: tab.threadId }),
    );
  };
  if (!current || tabs.length < 2) return null;
  return (
    <MobileSessionTabs key={scopedThreadKey(current)} tabs={tabs} current={current} open={open} />
  );
}

function SessionTabIcon({ tab }: { tab: SessionTab }) {
  const project = useProject(
    tab.kind === "project" && tab.ownerProjectId
      ? { environmentId: tab.environmentId, projectId: tab.ownerProjectId }
      : null,
  );
  if (tab.kind === "bot")
    return <BotvisMobileBotAvatar botId={tab.botId} avatar={tab.avatar} size={18} />;
  return (
    <ProjectFavicon
      environmentId={tab.environmentId}
      projectTitle={project?.title ?? (tab.owner || tab.title)}
      workspaceRoot={project?.workspaceRoot ?? null}
      faviconPath={project?.faviconPath ?? null}
      projectIcon={project?.projectIcon ?? null}
      size={18}
    />
  );
}

function MobileSessionTabs({
  tabs,
  current,
  open,
}: {
  readonly tabs: readonly SessionTab[];
  readonly current: SessionTab;
  readonly open: (target: SessionTab) => void;
}) {
  const gt = useGT();
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const activeKey = scopedThreadKey(current);
  return (
    <ScrollView
      ref={scroll}
      horizontal
      showsHorizontalScrollIndicator={false}
      className="grow-0 border-b border-border-subtle px-1"
      keyboardShouldPersistTaps="handled"
    >
      {tabs.map((tab) => {
        const key = scopedThreadKey(tab);
        const active = key === activeKey;
        const owner = tab.owner !== tab.title ? tab.owner : "";
        const title = owner ? owner + " · " + tab.title : tab.title;
        return (
          <View
            key={key}
            onLayout={
              active
                ? (event) =>
                    scroll.current?.scrollTo({
                      x: Math.max(0, event.nativeEvent.layout.x - 12),
                      animated: false,
                    })
                : undefined
            }
            className={
              active
                ? "flex-row items-center border-b-2 border-primary bg-card"
                : "flex-row items-center border-b-2 border-transparent"
            }
          >
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={title}
              onPress={() => {
                if (!active) open(tab);
              }}
              className="h-11 max-w-48 flex-row items-center gap-1.5 pl-3 active:opacity-60"
            >
              <SessionTabIcon tab={tab} />
              {owner ? (
                <Text className="max-w-16 text-foreground-muted" textRole="micro" numberOfLines={1}>
                  {owner}
                </Text>
              ) : null}
              <Text
                textRole="caption"
                className={
                  active
                    ? "shrink font-t3-medium text-foreground"
                    : "shrink text-foreground-secondary"
                }
                numberOfLines={1}
              >
                {tab.title}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Close tab") + " " + title}
              className="size-11 items-center justify-center active:opacity-60"
              onPress={() => {
                const next = sessionTabs.close(tab, current);
                if (next) open(next);
              }}
            >
              <SymbolView name="xmark" size={13} tintColorClassName="accent-icon-muted" />
            </Pressable>
          </View>
        );
      })}
    </ScrollView>
  );
}
