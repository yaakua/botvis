import { useGT, useMessages } from "gt-react-native";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { FilePreviewGallery, useFilePreviewGallery } from "./ui/FilePreviewGallery";
import { composerImageGallery } from "../lib/composerImageGallery";
import { SymbolView } from "./ui/AppSymbol";
import { imageMimeType } from "@t3tools/shared/image";
import { videoMimeType } from "@t3tools/shared/video";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { Paths } from "expo-file-system";
import { Image, Pressable, View } from "react-native";
import { DrawerSafeHorizontalScrollView } from "../features/botvis/PhoneDrawerHorizontalScrollGuard";

import { AppText as Text } from "./ui/AppText";
import { MaterializedPreviewKey, materializedPreviewAtom } from "../lib/composerImagePreview";
import { PierreEntryIcon } from "./PierreEntryIcon";
import {
  isFileBackedComposerAttachment,
  type DraftComposerAttachment,
  type DraftComposerFileAttachment,
  type DraftComposerImageAttachment,
} from "../lib/composerImages";
import { resolveOwnedComposerAttachmentFileUri } from "../lib/composerAttachmentFiles";
import { rememberDraftImage } from "../lib/sentImageHandoff";
import { VideoAttachmentTile } from "./VideoAttachmentTile";
import { type MediaActionsSource } from "../lib/mediaActionsSource";
import { PresentationSource } from "./ui/NativePresentation";
import type { FilePreviewSource } from "./ui/FilePreviewModal";
import { isPdfFile } from "../lib/filePreview";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  retryComposerAttachmentUpload,
  useComposerAttachmentUploadState,
} from "../state/composer-attachment-uploads";

export interface ComposerAttachmentStripProps {
  readonly environmentId?: EnvironmentId;
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly onRemove: (imageId: string) => void;
  readonly onPressPreview?: (source: FilePreviewSource) => void;
  readonly onPressVideo?: (
    attachment: DraftComposerFileAttachment,
    sourceIdentifier: string,
  ) => void;
  readonly onPressDocument?: (attachment: DraftComposerFileAttachment) => void;
  readonly imageSize?: number;
  readonly imageBorderRadius?: number;
  readonly removeButtonPlacement?: "overlay" | "gutter";
}

type ComposerAttachmentThumbnailProps = {
  readonly environmentId?: EnvironmentId;
  readonly attachment: DraftComposerAttachment;
  readonly size: number;
  readonly borderRadius: number;
  readonly compact?: boolean;
  readonly onPressPreview?: (source: FilePreviewSource) => void;
  readonly onPressVideo?: (
    attachment: DraftComposerFileAttachment,
    sourceIdentifier: string,
  ) => void;
  readonly onPressDocument?: (attachment: DraftComposerFileAttachment) => void;
};

export function ComposerAttachmentThumbnail(props: ComposerAttachmentThumbnailProps) {
  const gt = useGT();
  const upload = useComposerAttachmentUploadState(props.environmentId, props.attachment.id);
  const percent =
    upload?.status === "uploading"
      ? Math.min(100, Math.max(0, Math.floor(upload.progress * 100)))
      : 0;
  return (
    <View style={{ width: props.size, height: props.size }}>
      <ComposerAttachmentContent {...props} />
      {upload?.status === "uploading" ? (
        <View
          pointerEvents="none"
          accessibilityRole="text"
          accessibilityLabel={gt("Uploading {name}, {percent}%", {
            name: props.attachment.name,
            percent,
          })}
          className={
            props.compact
              ? "absolute inset-0 items-center justify-end overflow-hidden bg-black/45 px-1 pb-1"
              : "absolute inset-0 items-center justify-end overflow-hidden bg-black/45 px-2 pb-2"
          }
          style={{ borderRadius: props.borderRadius }}
        >
          <View className="flex-row items-center gap-0.5 rounded-full bg-black/55 px-1.5 py-0.5">
            <SymbolView
              name={upload.retrying ? "arrow.clockwise" : "arrow.up"}
              size={props.compact ? 8 : 9}
              tintColor="#ffffff"
              type="monochrome"
            />
            {!props.compact ? (
              <Text className="font-t3-medium text-2xs tabular-nums text-white">{percent}%</Text>
            ) : null}
          </View>
          <View className="mt-1 h-[3px] w-full overflow-hidden rounded-full bg-white/25">
            <View
              className="h-full rounded-full bg-white"
              style={{ width: `${Math.max(8, percent)}%` }}
            />
          </View>
        </View>
      ) : null}
      {upload?.status === "failed" ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Retry uploading {name}", { name: props.attachment.name })}
          accessibilityHint={upload.reason}
          onPress={() =>
            props.environmentId &&
            retryComposerAttachmentUpload(props.environmentId, props.attachment.id)
          }
          className="absolute inset-0 items-center justify-center overflow-hidden border-2 border-danger-foreground bg-black/60 active:bg-black/75"
          style={{ borderRadius: props.borderRadius }}
        >
          <View className="flex-row items-center gap-1 rounded-full bg-danger px-2 py-0.5">
            <SymbolView
              name="arrow.clockwise"
              size={props.compact ? 9 : 10}
              tintColorClassName="accent-danger-foreground"
              type="monochrome"
            />
            {!props.compact ? (
              <Text className="font-t3-medium text-2xs text-danger-foreground">{gt("Retry")}</Text>
            ) : null}
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Fabric re-parses URLs each layout; large data URLs can stall and abort commits. */
const INLINE_PREVIEW_FALLBACK_MAX_CHARS = 256_000;

const noMaterializedPreview = Atom.make(AsyncResult.initial<string | null>()).pipe(
  Atom.withLabel("composer-image-preview:none"),
);

function useComposerImagePreviewUri(attachment: DraftComposerImageAttachment): string | null {
  const { fileUri, previewUri } = attachment;
  const inlinePreview = fileUri === undefined && previewUri.startsWith("data:");
  const materialized = useAtomValue(
    inlinePreview
      ? materializedPreviewAtom(new MaterializedPreviewKey(attachment))
      : noMaterializedPreview,
  );
  if (fileUri !== undefined) {
    // Reinstalls move the app container, so a stored file URI may point at the old one.
    const owned = resolveOwnedComposerAttachmentFileUri(fileUri, Paths.document.uri);
    if (owned !== null) return owned;
    return previewUri.startsWith("data:") ? fileUri : previewUri;
  }
  if (inlinePreview) {
    if (!AsyncResult.isSuccess(materialized)) return null;
    return (
      materialized.value ??
      (previewUri.length <= INLINE_PREVIEW_FALLBACK_MAX_CHARS ? previewUri : null)
    );
  }
  return previewUri;
}

function ComposerImageAttachment(
  props: ComposerAttachmentThumbnailProps & { readonly attachment: DraftComposerImageAttachment },
) {
  const gt = useGT();
  const { attachment } = props;
  const withGallery = useFilePreviewGallery();
  const style = { width: props.size, height: props.size, borderRadius: props.borderRadius };
  const previewUri = useComposerImagePreviewUri(attachment);
  const sourceIdentifier = `draft-image:${attachment.id}`;
  return (
    <PresentationSource identifier={sourceIdentifier}>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={gt("Open {name}", { name: attachment.name })}
        disabled={!props.onPressPreview}
        onPress={() =>
          props.onPressPreview?.(
            withGallery(
              isFileBackedComposerAttachment(attachment)
                ? { kind: "image", attachment, name: attachment.name, sourceIdentifier }
                : {
                    kind: "image",
                    uri: attachment.dataUrl ?? attachment.previewUri,
                    name: attachment.name,
                    sourceIdentifier,
                  },
            ),
          )
        }
      >
        <Image
          source={previewUri === null ? undefined : { uri: previewUri }}
          style={style}
          className="bg-subtle"
          resizeMode="cover"
          onLoad={({ nativeEvent: { source } }) => {
            if (previewUri !== null)
              rememberDraftImage(attachment.id, {
                uri: previewUri,
                aspectRatio: source.width / source.height,
              });
          }}
        />
      </Pressable>
    </PresentationSource>
  );
}

function ComposerAttachmentContent(props: ComposerAttachmentThumbnailProps) {
  const { attachment } = props;
  // The document picker types every pick as a plain file, so a picture arrives here as one.
  if (attachment.type === "image" || imageMimeType(attachment) !== null) {
    const { source: _droppedSource, ...rest } = attachment;
    return (
      <ComposerImageAttachment
        {...props}
        attachment={
          attachment.type === "image"
            ? attachment
            : { ...rest, type: "image", previewUri: attachment.fileUri }
        }
      />
    );
  }
  const onPressVideo = props.onPressVideo;
  if (onPressVideo && videoMimeType(attachment) !== null) {
    return (
      <ComposerVideoAttachment {...props} attachment={attachment} onPressVideo={onPressVideo} />
    );
  }
  return <ComposerFileAttachment {...props} attachment={attachment} />;
}

function ComposerFileAttachment(
  props: ComposerAttachmentThumbnailProps & { readonly attachment: DraftComposerFileAttachment },
) {
  const gt = useGT();
  const messages = useMessages();
  const { attachment } = props;
  const style = { width: props.size, height: props.size, borderRadius: props.borderRadius };
  const canPreview = isPdfFile(attachment) && props.onPressPreview !== undefined;
  const sourceIdentifier = `draft-file:${attachment.id}`;
  const onPressDocument = props.onPressDocument;
  const sizeLabel = formatAttachmentSize(attachment.sizeBytes, messages);
  return (
    <>
      <PresentationSource identifier={sourceIdentifier}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Open {name}", { name: attachment.name })}
          disabled={!canPreview && onPressDocument === undefined}
          onPress={() =>
            canPreview
              ? props.onPressPreview?.({
                  kind: "pdf",
                  name: attachment.name,
                  attachment,
                  sourceIdentifier,
                })
              : onPressDocument?.(attachment)
          }
          className={
            props.compact
              ? "items-center justify-center border border-border/60 bg-subtle"
              : "items-center justify-center gap-0.5 border border-border/60 bg-subtle px-2"
          }
          style={style}
        >
          <PierreEntryIcon path={attachment.name} kind="file" size={props.compact ? 15 : 20} />
          {!props.compact ? (
            <>
              <Text
                className="w-full text-center font-t3-medium text-2xs text-foreground"
                numberOfLines={1}
              >
                {attachment.name}
              </Text>
              <Text
                className="w-full text-center text-[10px] tabular-nums text-foreground-muted"
                numberOfLines={1}
              >
                {sizeLabel}
              </Text>
            </>
          ) : null}
        </Pressable>
      </PresentationSource>
    </>
  );
}

function ComposerVideoAttachment(props: {
  readonly attachment: DraftComposerFileAttachment;
  readonly size: number;
  readonly borderRadius: number;
  readonly compact?: boolean;
  readonly onPressVideo: (
    attachment: DraftComposerFileAttachment,
    sourceIdentifier: string,
  ) => void;
}) {
  const { attachment } = props;
  const sourceIdentifier = `draft:${attachment.id}`;
  const style = { width: props.size, height: props.size, borderRadius: props.borderRadius };
  const actionsSource: MediaActionsSource = {
    name: attachment.name,
    mimeType: videoMimeType(attachment) ?? attachment.mimeType,
    sourceIdentifier,
    attachment,
  };

  return (
    <VideoAttachmentTile
      name={attachment.name}
      sourceIdentifier={sourceIdentifier}
      thumbnailSource={attachment}
      compact={props.compact}
      onPress={() => props.onPressVideo(attachment, sourceIdentifier)}
      actionsSource={actionsSource}
      style={style}
    />
  );
}

export function ComposerAttachmentStrip(props: ComposerAttachmentStripProps) {
  const gt = useGT();
  const gallery = composerImageGallery(props.attachments);
  const size = props.imageSize ?? 72;
  const radius = props.imageBorderRadius ?? 16;
  const removeButtonPlacement = props.removeButtonPlacement ?? "overlay";
  const removeButtonGutter = removeButtonPlacement === "gutter" ? 10 : 0;

  if (props.attachments.length === 0) {
    return null;
  }

  return (
    <FilePreviewGallery value={gallery}>
      <DrawerSafeHorizontalScrollView
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        className="grow-0"
      >
        <View className="flex-row gap-2.5">
          {props.attachments.map((attachment) => (
            <View
              key={attachment.id}
              className="relative"
              style={{
                paddingTop: removeButtonGutter,
                paddingRight: removeButtonGutter,
              }}
            >
              <ComposerAttachmentThumbnail
                environmentId={props.environmentId}
                attachment={attachment}
                size={size}
                borderRadius={radius}
                onPressPreview={props.onPressPreview}
                onPressVideo={props.onPressVideo}
                onPressDocument={props.onPressDocument}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("Remove {name}", { name: attachment.name })}
                className="absolute h-[22px] w-[22px] items-center justify-center rounded-[11px] bg-black/55"
                style={{
                  top: removeButtonPlacement === "gutter" ? 0 : 4,
                  right: removeButtonPlacement === "gutter" ? 0 : 4,
                }}
                hitSlop={6}
                onPress={() => props.onRemove(attachment.id)}
              >
                <SymbolView
                  name="xmark"
                  size={9}
                  tintColor="#ffffff"
                  type="monochrome"
                  weight="bold"
                />
              </Pressable>
            </View>
          ))}
        </View>
      </DrawerSafeHorizontalScrollView>
    </FilePreviewGallery>
  );
}
