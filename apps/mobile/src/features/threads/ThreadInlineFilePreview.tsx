import { useIsFocused } from "@react-navigation/native";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { useAudioPlayerStatus } from "expo-audio";
import { useGT, useMessages } from "gt-react-native";
import { useContext, useEffect, useRef, useState } from "react";
import { AppState, Pressable, View } from "react-native";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { filePreviewKey } from "../../lib/filePreviewGallery";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useFullscreenVideoOpen, useMediaAudioSessionHold } from "../../lib/videoAudioSession";
import { MarkdownBlockSlotLayoutContext } from "../../native/markdownBlockSlotLayoutContext";
import { useRefreshAssetUrl } from "../../state/assets";
import { ThreadMediaRetainContext, ThreadMediaVisibleContext } from "./ThreadMarkdownVideo";
import {
  acquireAudioSession,
  activateAudioSession,
  isAudioSessionOwner,
  pauseAudioPlayer,
  releaseAudioSession,
} from "../../lib/audioSession";
import { usePlaybackAudioPlayer } from "../voice-input/usePlaybackAudioPlayer";

type PreviewProps = {
  readonly source: FilePreviewSource;
  readonly sizeBytes?: number;
  readonly onOpen: () => void;
  readonly onPlaybackStart?: () => void;
  readonly onLongPress?: () => void;
};

function timestamp(seconds: number) {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

function AudioCardDetailsButton(props: {
  readonly name: string;
  readonly subtitle: string;
  readonly hasError?: boolean;
  readonly onOpen: () => void;
  readonly onLongPress?: () => void;
}) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("Open {name}", { name: props.name })}
      onPress={props.onOpen}
      onLongPress={props.onLongPress}
      className="min-w-0 flex-1 flex-row items-center gap-2 rounded-lg py-0.5 active:opacity-70"
    >
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
          {props.name}
        </Text>
        <View className="flex-row items-center gap-1.5">
          <SymbolView
            name={props.hasError ? "exclamationmark.triangle" : "headphones"}
            size={12}
            tintColorClassName={
              props.hasError ? "accent-danger-foreground" : "accent-foreground-muted"
            }
          />
          <Text
            className={
              props.hasError
                ? "min-w-0 flex-1 text-xs text-danger-foreground"
                : "min-w-0 flex-1 text-xs text-foreground-muted"
            }
            numberOfLines={1}
          >
            {props.subtitle}
          </Text>
        </View>
      </View>
      <SymbolView name="chevron.right" size={13} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}

function InlineAudio(
  props: PreviewProps & {
    readonly resolveUri: () => Promise<string | null>;
    readonly onPlaybackActivityChange?: (active: boolean) => void;
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const { onPlaybackActivityChange } = props;
  // An empty source keeps native buffering off until the user explicitly plays.
  const player = usePlaybackAudioPlayer(null);
  const status = useAudioPlayerStatus(player);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [trackWidth, setTrackWidth] = useState(0);
  const active = useRef(true);
  const requestGeneration = useRef(0);
  const playRequested = useRef(false);
  const audioToken = useRef<ReturnType<typeof acquireAudioSession> | null>(null);
  const [playbackRequested, setPlaybackRequested] = useState(false);
  const requestPlayback = (requested: boolean) => {
    playRequested.current = requested;
    setPlaybackRequested(requested);
    if (!requested) {
      requestGeneration.current += 1;
      setLoading(false);
      if (audioToken.current) {
        void releaseAudioSession(audioToken.current).catch(() => {});
        audioToken.current = null;
      }
    }
  };
  useMediaAudioSessionHold(status.playing);
  const fullscreenVideoOpen = useFullscreenVideoOpen();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the play request on fullscreen video, finish or error, and pauses the player for fullscreen
  useEffect(() => {
    if (fullscreenVideoOpen || status.didJustFinish || status.error) {
      // oxlint-disable-next-line react/set-state-in-effect -- Native completion and fullscreen takeover invalidate the pending playback request.
      requestPlayback(false);
    }
    if (status.didJustFinish || status.error) onPlaybackActivityChange?.(false);
    if (fullscreenVideoOpen) pauseAudioPlayer(player);
  }, [
    fullscreenVideoOpen,
    status.didJustFinish,
    status.error,
    player,
    requestPlayback,
    onPlaybackActivityChange,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to AppState to pause audio in the background and releases the audio session on cleanup
  useEffect(() => {
    active.current = true;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        requestPlayback(false);
        pauseAudioPlayer(player);
      }
    });
    return () => {
      active.current = false;
      playRequested.current = false;
      requestGeneration.current += 1;
      if (audioToken.current) {
        void releaseAudioSession(audioToken.current).catch(() => {});
        audioToken.current = null;
      }
      subscription.remove();
    };
  }, [player, requestPlayback]);
  const toggle = () => {
    if (status.playing || playRequested.current) {
      requestPlayback(false);
      return pauseAudioPlayer(player);
    }
    const token = acquireAudioSession(
      "playback",
      () => {
        requestPlayback(false);
        pauseAudioPlayer(player);
      },
      () => {
        try {
          pauseAudioPlayer(player);
        } catch {}
      },
    );
    if (!isAudioSessionOwner(token)) return;
    props.onPlaybackStart?.();
    onPlaybackActivityChange?.(true);
    audioToken.current = token;
    requestPlayback(true);
    const generation = ++requestGeneration.current;
    const isCurrentRequest = () =>
      active.current &&
      playRequested.current &&
      requestGeneration.current === generation &&
      isAudioSessionOwner(token);
    setLoading(true);
    setError(false);
    void Promise.resolve()
      .then(async () => {
        if (!isCurrentRequest()) return;
        if (!status.isLoaded || status.error) {
          const uri = await props.resolveUri();
          if (!isCurrentRequest() || AppState.currentState !== "active") return;
          if (!uri) {
            requestPlayback(false);
            onPlaybackActivityChange?.(false);
            setError(true);
            return;
          }
          player.replace({ uri });
        } else if (status.didJustFinish || status.currentTime >= status.duration) {
          await player.seekTo(0);
        }
        if (!isCurrentRequest() || AppState.currentState !== "active") return;
        await activateAudioSession(token);
        if (isCurrentRequest() && AppState.currentState === "active") player.play();
      })
      .catch(() => {
        if (isCurrentRequest()) {
          requestPlayback(false);
          onPlaybackActivityChange?.(false);
          setError(true);
        }
      })
      .finally(() => {
        if (isCurrentRequest()) setLoading(false);
      });
  };
  const hasError = error || Boolean(status.error);
  const progress =
    status.duration > 0 ? Math.min(1, Math.max(0, status.currentTime / status.duration)) : 0;
  const playing = playbackRequested || status.playing;
  const busy = loading || (playbackRequested && status.isBuffering);
  const canSeek = status.isLoaded && status.duration > 0 && !hasError;
  const subtitle = hasError
    ? gt("Unavailable · tap play to retry")
    : busy
      ? gt("Loading…")
      : props.sizeBytes !== undefined
        ? gt("Audio · {size}", { size: formatAttachmentSize(props.sizeBytes, messages) })
        : gt("Audio");

  return (
    <>
      <View className="min-h-[60px] flex-row items-center gap-3 px-3 pt-3 pb-1.5">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            playing ? gt("Pause audio") : hasError ? gt("Retry audio") : gt("Play audio")
          }
          accessibilityState={{ busy }}
          onPress={toggle}
          className={
            hasError
              ? "h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border bg-subtle-strong active:opacity-80"
              : "h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary active:opacity-85"
          }
        >
          {busy ? (
            <AppActivityIndicator size="small" colorClassName="accent-primary-foreground" />
          ) : hasError ? (
            <SymbolView name="arrow.clockwise" size={18} tintColorClassName="accent-foreground" />
          ) : (
            <SymbolView
              name={playing ? "pause" : "play"}
              size={18}
              tintColorClassName="accent-primary-foreground"
              style={playing ? undefined : { marginLeft: 2 }}
            />
          )}
        </Pressable>
        <AudioCardDetailsButton
          name={props.source.name ?? gt("Audio")}
          subtitle={subtitle}
          hasError={hasError}
          onOpen={() => {
            requestPlayback(false);
            pauseAudioPlayer(player);
            props.onOpen();
          }}
          onLongPress={props.onLongPress}
        />
      </View>
      <View className="px-3 pt-0.5 pb-2.5">
        <Pressable
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: status.duration || 0, now: status.currentTime }}
          disabled={!canSeek}
          hitSlop={6}
          onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
          onPress={(event) => {
            if (!canSeek || trackWidth <= 0) return;
            const ratio = Math.min(1, Math.max(0, event.nativeEvent.locationX / trackWidth));
            void player.seekTo(ratio * status.duration).catch(() => {});
          }}
          className="h-4 justify-center"
        >
          <View className="h-1.5 w-full overflow-hidden rounded-full bg-foreground-muted/25">
            <View
              className="h-full rounded-full bg-primary"
              style={{ width: `${progress * 100}%` }}
            />
          </View>
          {status.isLoaded && (playing || progress > 0) ? (
            <View
              pointerEvents="none"
              className="absolute h-2.5 w-2.5 rounded-full bg-primary"
              style={{ left: `${progress * 100}%`, marginLeft: -5 }}
            />
          ) : null}
        </Pressable>
        <View className="mt-0.5 flex-row items-center justify-between">
          <Text
            className="text-[11px] text-foreground-muted"
            style={{ fontVariant: ["tabular-nums"] }}
            numberOfLines={1}
          >
            {timestamp(status.currentTime)}
          </Text>
          <Text
            className="text-[11px] text-foreground-muted"
            style={{ fontVariant: ["tabular-nums"] }}
            numberOfLines={1}
          >
            {status.isLoaded && status.duration > 0 ? timestamp(status.duration) : "--:--"}
          </Text>
        </View>
      </View>
    </>
  );
}

function AudioCardPlaceholder(props: PreviewProps) {
  const gt = useGT();
  const messages = useMessages();
  const subtitle =
    props.sizeBytes !== undefined
      ? gt("Audio · {size}", { size: formatAttachmentSize(props.sizeBytes, messages) })
      : gt("Audio");
  return (
    <>
      <View className="min-h-[60px] flex-row items-center gap-3 px-3 pt-3 pb-1.5">
        <View className="h-11 w-11 shrink-0 items-center justify-center rounded-full bg-subtle-strong">
          <SymbolView
            name="play"
            size={18}
            tintColorClassName="accent-foreground-muted"
            style={{ marginLeft: 2 }}
          />
        </View>
        <AudioCardDetailsButton
          name={props.source.name ?? gt("Audio")}
          subtitle={subtitle}
          onOpen={props.onOpen}
          onLongPress={props.onLongPress}
        />
      </View>
      <View className="px-3 pt-0.5 pb-2.5">
        <View className="h-4 justify-center">
          <View className="h-1.5 w-full rounded-full bg-foreground-muted/25" />
        </View>
        <View className="mt-0.5 flex-row items-center justify-between">
          <Text
            className="text-[11px] text-foreground-muted"
            style={{ fontVariant: ["tabular-nums"] }}
            numberOfLines={1}
          >
            0:00
          </Text>
          <Text
            className="text-[11px] text-foreground-muted"
            style={{ fontVariant: ["tabular-nums"] }}
            numberOfLines={1}
          >
            --:--
          </Text>
        </View>
      </View>
    </>
  );
}

function VisibleFilePreview(
  props: PreviewProps & { readonly onPlaybackActivityChange?: (active: boolean) => void },
) {
  // Each mounted preview owns its source; feed streaming must not restart a fetch or player.
  const [source] = useState(props.source);
  const refresh = useRefreshAssetUrl(
    "environmentId" in source ? source.environmentId : null,
    "resource" in source ? source.resource : null,
  );
  const resolveUri = () => ("uri" in source ? Promise.resolve(source.uri) : refresh());
  return <InlineAudio {...props} resolveUri={resolveUri} />;
}

export function ThreadInlineFilePreview(props: PreviewProps) {
  const visible = useContext(ThreadMediaVisibleContext);
  const focused = useIsFocused();
  const retainRow = useContext(ThreadMediaRetainContext);
  const notifySlotSizeChange = useContext(MarkdownBlockSlotLayoutContext);
  const lastLayoutHeightRef = useRef<number | null>(null);
  // Unmounting disposes the native player, so a started player stays mounted off-screen
  // (and its feed row out of recycling) until it finishes or fails. Leaving the screen
  // disposes it, so the latch resets too; the feed drops its row pin on blur itself.
  const [playbackActive, setPlaybackActive] = useState(false);
  if (!focused && playbackActive) setPlaybackActive(false);
  const onPlaybackActivityChange = (active: boolean) => {
    setPlaybackActive(active);
    retainRow(active);
  };
  return (
    <View
      onLayout={(event) => {
        const { height } = event.nativeEvent.layout;
        if (
          lastLayoutHeightRef.current !== null &&
          Math.abs(height - lastLayoutHeightRef.current) >= 1
        ) {
          lastLayoutHeightRef.current = height;
          notifySlotSizeChange?.();
          return;
        }
        lastLayoutHeightRef.current = height;
      }}
      className="my-2 w-full max-w-[420px] overflow-hidden rounded-2xl border border-border bg-card"
    >
      {focused && (visible || playbackActive) ? (
        <VisibleFilePreview
          key={filePreviewKey(props.source)}
          {...props}
          onPlaybackActivityChange={onPlaybackActivityChange}
        />
      ) : (
        <AudioCardPlaceholder {...props} />
      )}
    </View>
  );
}
