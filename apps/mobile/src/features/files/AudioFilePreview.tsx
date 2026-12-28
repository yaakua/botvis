import { Button } from "../../components/ui/Button";
import { useAudioPlayerStatus } from "expo-audio";
import { T, useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useFullscreenVideoOpen, useMediaAudioSessionHold } from "../../lib/videoAudioSession";
import { createAudioPlaybackSession } from "../../lib/audioSession";
import { usePlaybackAudioPlayer } from "../voice-input/usePlaybackAudioPlayer";

function timestamp(seconds: number) {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export function AudioFilePreview(props: { uri: string; onRetry: () => void }) {
  const player = usePlaybackAudioPlayer(props.uri);
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const status = useAudioPlayerStatus(player);
  const [playbackRequested, setPlaybackRequested] = useState(false);
  const playback = createAudioPlaybackSession(player, false, setPlaybackRequested);
  const [seekError, setSeekError] = useState(false);
  const [trackWidth, setTrackWidth] = useState(0);
  // Video teardown deactivates the shared iOS session, which would stop this player.
  useMediaAudioSessionHold(status.playing);
  const fullscreenVideoOpen = useFullscreenVideoOpen();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the shared audio session in step with the native player status and fullscreen video
  useEffect(() => {
    if (fullscreenVideoOpen || status.didJustFinish || status.error) playback.pause();
    else playback.playingChanged(status.playing);
  }, [fullscreenVideoOpen, status.didJustFinish, status.error, status.playing, playback]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to AppState to pause playback in the background, and pauses on cleanup
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") playback.pause();
    });
    return () => {
      subscription.remove();
      playback.pause();
    };
  }, [playback]);
  const seek = (seconds: number) => {
    setSeekError(false);
    void player.seekTo(seconds).catch(() => setSeekError(true));
  };
  const progress =
    status.duration > 0 ? Math.min(1, Math.max(0, status.currentTime / status.duration)) : 0;
  const canSeek = status.isLoaded && status.duration > 0 && !status.error;
  return (
    <ScrollView
      className="flex-1"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        gap: 24,
        paddingTop: 24,
        paddingBottom: Math.max(24, (insets.bottom ?? 0) + 16),
        paddingLeft: Math.max(24, (insets.left ?? 0) + 16),
        paddingRight: Math.max(24, (insets.right ?? 0) + 16),
      }}
    >
      <View className="h-20 w-20 items-center justify-center rounded-3xl border border-border bg-card">
        <SymbolView name="headphones" size={34} tintColorClassName="accent-primary" />
      </View>
      <View className="w-full max-w-[320px] gap-1.5">
        <Pressable
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: status.duration || 0, now: status.currentTime }}
          disabled={!canSeek}
          hitSlop={8}
          onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
          onPress={(event) => {
            if (!canSeek || trackWidth <= 0) return;
            const ratio = Math.min(1, Math.max(0, event.nativeEvent.locationX / trackWidth));
            seek(ratio * status.duration);
          }}
          className="h-5 justify-center"
        >
          <View className="h-2 w-full overflow-hidden rounded-full bg-foreground-muted/25">
            <View
              className="h-full rounded-full bg-primary"
              style={{ width: `${progress * 100}%` }}
            />
          </View>
          {status.isLoaded ? (
            <View
              pointerEvents="none"
              className="absolute h-3.5 w-3.5 rounded-full bg-primary"
              style={{ left: `${progress * 100}%`, marginLeft: -7 }}
            />
          ) : null}
        </Pressable>
        <View className="flex-row items-center justify-between">
          <Text className="text-xs text-foreground-muted" style={{ fontVariant: ["tabular-nums"] }}>
            {timestamp(status.currentTime)}
          </Text>
          <Text className="text-xs text-foreground-muted" style={{ fontVariant: ["tabular-nums"] }}>
            {status.isLoaded && status.duration > 0 ? timestamp(status.duration) : "--:--"}
          </Text>
        </View>
      </View>
      <View className="flex-row items-center gap-4">
        <Button
          label="−15s"
          tone="text"
          accessibilityLabel={gt("Back 15 seconds")}
          disabled={!status.isLoaded}
          onPress={() => seek(Math.max(0, status.currentTime - 15))}
        />
        <Button
          label={
            playbackRequested || status.playing
              ? gt("Pause")
              : !status.isLoaded
                ? gt("Loading…")
                : gt("Play")
          }
          tone="secondary"
          disabled={!status.isLoaded && !playbackRequested}
          onPress={() => {
            if (status.playing || playback.requested) playback.pause();
            else {
              setSeekError(false);
              void playback
                .play(
                  status.didJustFinish || status.currentTime >= status.duration
                    ? () => player.seekTo(0)
                    : undefined,
                )
                .catch(() => setSeekError(true));
            }
          }}
        />
        <Button
          label="+15s"
          tone="text"
          accessibilityLabel={gt("Forward 15 seconds")}
          disabled={!status.isLoaded}
          onPress={() => seek(Math.min(status.duration, status.currentTime + 15))}
        />
      </View>
      {status.error || seekError ? (
        <View className="items-center gap-3">
          <Text className="text-center text-foreground">
            <T>This audio could not be played. Try again or save it to open in another app.</T>
          </Text>
          <View className="items-center">
            <Button label={gt("Try again")} tone="secondary" onPress={props.onRetry} />
          </View>
        </View>
      ) : null}
    </ScrollView>
  );
}
