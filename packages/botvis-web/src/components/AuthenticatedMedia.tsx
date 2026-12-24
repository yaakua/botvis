import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type AudioHTMLAttributes,
  type ImgHTMLAttributes,
  type ReactNode,
  type Ref,
  type VideoHTMLAttributes,
} from "react";
import { useBotvisApi } from "../context/BotvisContext.tsx";

export function withVideoFirstFrameHint(url: string): string {
  if (!url || url.startsWith("blob:") || url.startsWith("data:") || url.includes("#")) {
    return url;
  }
  return `${url}#t=0.001`;
}

export function isBotvisProtectedMediaUrl(url: string): boolean {
  return (
    url.includes("/api/extensions/botvis.core/assets/") ||
    url.includes("/api/extensions/botvis.core/asset-hub/media/") ||
    url.includes("/api/extensions/botvis.core/artifacts/")
  );
}

/**
 * Resolves a media URL for native HTML elements (<img>, <video>, <audio>).
 * Uses the direct URL first (fast streaming with Range support), and if the browser element
 * fails to load a protected Botvis endpoint (e.g. DPoP remote/relay or older desktop shell),
 * transparently falls back once to an authenticated `fetch` blob URL.
 */
export function useAuthenticatedMediaSrc(
  rawSrc: string | null | undefined,
  options?: {
    readonly videoFirstFrame?: boolean | undefined;
    readonly onFinalError?: (() => void) | undefined;
  },
): {
  readonly src: string | null;
  readonly failed: boolean;
  readonly handleError: () => void;
} {
  const api = useBotvisApi();
  const normalizedSrc = rawSrc?.trim() || null;
  const onFinalError = options?.onFinalError;
  const [fallbackState, setFallbackState] = useState<{
    readonly forSrc: string;
    readonly blobUrl: string | null;
    readonly attempted: boolean;
    readonly failed: boolean;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const currentFallback =
    normalizedSrc && fallbackState?.forSrc === normalizedSrc ? fallbackState : null;
  const activeBlobUrl = currentFallback?.blobUrl ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revokes browser Blob object URL when replaced or unmounted
  useEffect(() => {
    if (!activeBlobUrl) return;
    return () => {
      URL.revokeObjectURL(activeBlobUrl);
    };
  }, [activeBlobUrl]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts any in-flight fallback media fetch on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleError = useCallback(() => {
    if (!normalizedSrc) return;
    if (
      currentFallback?.attempted ||
      normalizedSrc.startsWith("blob:") ||
      normalizedSrc.startsWith("data:") ||
      !isBotvisProtectedMediaUrl(normalizedSrc) ||
      typeof api.fetchMediaBlob !== "function"
    ) {
      setFallbackState({
        forSrc: normalizedSrc,
        blobUrl: null,
        attempted: true,
        failed: true,
      });
      onFinalError?.();
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setFallbackState({
      forSrc: normalizedSrc,
      blobUrl: null,
      attempted: true,
      failed: false,
    });

    void api
      .fetchMediaBlob(normalizedSrc, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        const objectUrl = URL.createObjectURL(blob);
        setFallbackState({
          forSrc: normalizedSrc,
          blobUrl: objectUrl,
          attempted: true,
          failed: false,
        });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFallbackState({
          forSrc: normalizedSrc,
          blobUrl: null,
          attempted: true,
          failed: true,
        });
        onFinalError?.();
      });
  }, [api, currentFallback?.attempted, normalizedSrc, onFinalError]);

  const baseSrc = activeBlobUrl ?? normalizedSrc;
  const resolvedSrc =
    baseSrc && options?.videoFirstFrame ? withVideoFirstFrameHint(baseSrc) : baseSrc;

  return {
    src: resolvedSrc,
    failed: Boolean(currentFallback?.failed),
    handleError,
  };
}

export function AuthenticatedImage(
  props: Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & {
    readonly src: string | null | undefined;
    readonly fallback?: ReactNode;
  },
) {
  const { src: rawSrc, fallback = null, onError, ...rest } = props;
  const { src, failed, handleError } = useAuthenticatedMediaSrc(rawSrc);

  if (!src || failed) {
    return <>{fallback}</>;
  }

  return (
    <img
      {...rest}
      src={src}
      onError={(event) => {
        handleError();
        onError?.(event);
      }}
    />
  );
}

export function AuthenticatedVideo(
  props: Omit<VideoHTMLAttributes<HTMLVideoElement>, "src"> & {
    readonly src: string | null | undefined;
    readonly videoRef?: Ref<HTMLVideoElement> | undefined;
    readonly firstFrameHint?: boolean | undefined;
    readonly onFinalError?: (() => void) | undefined;
  },
) {
  const { src: rawSrc, videoRef, firstFrameHint = false, onFinalError, onError, ...rest } = props;
  const { src, handleError } = useAuthenticatedMediaSrc(rawSrc, {
    videoFirstFrame: firstFrameHint,
    onFinalError,
  });

  if (!src) return null;

  return (
    <video
      {...rest}
      ref={videoRef}
      src={src}
      onError={(event) => {
        handleError();
        onError?.(event);
      }}
    />
  );
}

export function AuthenticatedAudio(
  props: Omit<AudioHTMLAttributes<HTMLAudioElement>, "src"> & {
    readonly src: string | null | undefined;
    readonly audioRef?: Ref<HTMLAudioElement> | undefined;
  },
) {
  const { src: rawSrc, audioRef, onError, ...rest } = props;
  const { src, handleError } = useAuthenticatedMediaSrc(rawSrc);

  if (!src) return null;

  return (
    <audio
      {...rest}
      ref={audioRef}
      src={src}
      onError={(event) => {
        handleError();
        onError?.(event);
      }}
    />
  );
}
