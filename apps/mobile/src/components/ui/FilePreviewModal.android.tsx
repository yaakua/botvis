import { T, useGT } from "gt-react-native";

import { Button } from "./Button";
import * as Dialog from "./Dialog";
import { useEffect, useEffectEvent } from "react";
import { Modal, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { openAttachmentInViewer } from "../../lib/attachmentDownload";
import { useMediaActions } from "../../state/mediaActions";
import type {
  FilePreviewModalProps,
  FilePreviewViewerProps,
  ResolvedFilePreviewDocument,
} from "./FilePreviewModal.types";
import { FilePreviewSession } from "./FilePreviewSession";
import { AndroidImageGalleryViewer } from "./AndroidImageGalleryViewer.android";

export type {
  FilePreviewItem,
  FilePreviewSource,
  ResolvedFilePreviewSource,
} from "./FilePreviewModal.types";
import { PdfPreview } from "../PdfPreview";
import { SheetHeader } from "./SheetHeader";
import { AppText as Text } from "./AppText";

function PdfDocumentPreview(props: {
  readonly source: ResolvedFilePreviewDocument;
  readonly onRequestClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const media = useMediaActions(props.source.actionsSource);
  const save = media.actions.find((action) => action.id === "save");
  return (
    <Modal
      animationType="slide"
      onRequestClose={props.onRequestClose}
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={["portrait", "landscape"]}
    >
      <View
        className="flex-1 bg-card"
        style={{
          paddingTop: insets.top ?? 0,
          paddingBottom: insets.bottom ?? 0,
          paddingLeft: insets.left ?? 0,
          paddingRight: insets.right ?? 0,
        }}
      >
        <SheetHeader
          presentation="inline"
          title={props.source.name ?? gt("PDF")}
          onClose={props.onRequestClose}
          actions={
            save
              ? [
                  {
                    accessibilityLabel: gt("Save or share"),
                    icon: "square.and.arrow.up",
                    disabled: save.disabled,
                    loading: media.sharing,
                    onPress: () => void save.run(),
                  },
                ]
              : []
          }
        />
        <PdfPreview uri={props.source.uri} />
      </View>
    </Modal>
  );
}

function DocumentPreview(props: {
  readonly source: ResolvedFilePreviewDocument;
  readonly onRequestClose: () => void;
  readonly onOpenError?: (error: unknown) => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { uri, name } = props.source;
  const onRequestClose = useEffectEvent(props.onRequestClose);
  const onOpenError = useEffectEvent((error: unknown) => {
    if (props.onOpenError) props.onOpenError(error);
    else
      Dialog.alert(
        gt("Could not open document"),
        gt("A compatible viewer must be installed. Check your connection and try again."),
      );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the attachment in an external viewer and aborts the open on cleanup
  useEffect(() => {
    const controller = new AbortController();
    const input = {
      uri,
      attachment: {
        name: name ?? "Document",
        mimeType:
          props.source.mimeType ??
          (props.source.kind === "pdf" ? "application/pdf" : "application/octet-stream"),
      },
      signal: controller.signal,
    };
    const opened = openAttachmentInViewer(input);
    void opened
      .catch((error: unknown) => {
        if (!controller.signal.aborted) onOpenError(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) onRequestClose();
      });
    return () => controller.abort();
  }, [uri, name, props.source.mimeType, props.source.kind]);
  return (
    <Modal
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={["portrait", "landscape"]}
      onRequestClose={props.onRequestClose}
    >
      <View
        className="flex-1 items-center justify-center bg-backdrop p-6"
        style={{
          paddingTop: Math.max(24, insets.top ?? 0),
          paddingBottom: Math.max(24, insets.bottom ?? 0),
          paddingLeft: Math.max(24, insets.left ?? 0),
          paddingRight: Math.max(24, insets.right ?? 0),
        }}
      >
        <View className="w-full max-w-sm gap-4 rounded-2xl bg-sheet-solid p-6">
          <Text className="font-t3-semibold text-foreground">
            <T>Opening document…</T>
          </Text>
          <Text className="text-foreground-muted" numberOfLines={2}>
            {name ?? gt("Document")}
          </Text>
          <View className="items-end">
            <Button label={gt("Cancel")} tone="text" onPress={props.onRequestClose} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function AndroidFilePreview(props: FilePreviewViewerProps) {
  const { source } = props;
  if (source.kind === "pdf") return <PdfDocumentPreview {...props} source={source} />;
  if (source.kind !== "image") return <DocumentPreview {...props} source={source} />;
  const selected = source.images[source.selectedIndex]!;
  const images = source.images.filter((image) => !image.failed);
  const resolvedIndex = images.indexOf(selected);
  const selectedIndex = resolvedIndex >= 0 ? resolvedIndex : 0;
  const gallery = { ...source, images, selectedIndex };
  return <AndroidImageGalleryViewer source={gallery} onRequestClose={props.onRequestClose} />;
}

/** Shows images, PDFs and documents full screen. */
export function FilePreviewModal(props: FilePreviewModalProps) {
  return <FilePreviewSession {...props} progressiveGallery={false} Viewer={AndroidFilePreview} />;
}
