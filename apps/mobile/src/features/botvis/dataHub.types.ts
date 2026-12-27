export interface MobileDataField {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly required?: boolean | undefined;
  readonly options?: ReadonlyArray<string> | undefined;
}

export interface MobileDataTable {
  readonly id: string;
  readonly name: string;
  readonly fields: ReadonlyArray<MobileDataField>;
  readonly system?: boolean | undefined;
}

export interface MobileDataSpace {
  readonly id: string;
  readonly name: string;
  readonly tables: ReadonlyArray<MobileDataTable>;
}

export interface MobileDataRow {
  readonly id: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type MobileBotAssetKind =
  | "image"
  | "video"
  | "audio"
  | "document"
  | "markdown"
  | "copy"
  | "file";

export type MobileBotAssetStatus = "draft" | "starred" | "approved" | "archived";

export interface MobileBotAssetRecord {
  readonly id: string;
  readonly title: string;
  readonly kind: MobileBotAssetKind;
  readonly status: MobileBotAssetStatus;
  readonly lifecycle?: "staging" | "saved" | undefined;
  readonly mimeType: string;
  readonly byteSize?: number | undefined;
  readonly botId?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly localPath?: string | null | undefined;
  readonly contentText?: string | null | undefined;
  readonly previewText?: string | null | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MobileLocalAssetHubStatus {
  readonly enabled: boolean;
  readonly effectiveStorageDir?: string | null | undefined;
  readonly projectCount?: number | undefined;
  readonly assetCount?: number | undefined;
  readonly packageCount?: number | undefined;
}

export interface MobileAssetHubProject {
  readonly id: string;
  readonly name: string;
  readonly slug?: string | undefined;
  readonly project_type?: string | undefined;
  readonly category?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly is_active?: boolean | undefined;
  readonly created_at?: string | undefined;
  readonly updated_at?: string | undefined;
}

export interface MobileAssetHubPackage {
  readonly id: string;
  readonly project_id?: string | null | undefined;
  readonly title: string;
  readonly status: string;
  readonly platform?: string | null | undefined;
  readonly body_text?: string | null | undefined;
  readonly created_at?: string | undefined;
  readonly updated_at?: string | undefined;
}
