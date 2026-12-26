export type ParityLevel = "none" | "remind" | "warn";

interface PairedSurfaceRule {
  readonly id: string;
  readonly label: string;
  readonly pcPattern: RegExp;
  readonly mobilePattern: RegExp;
  readonly sharedPattern: RegExp;
  readonly contractTest: string;
}

export interface ParitySurfaceMatch {
  readonly id: string;
  readonly label: string;
  readonly pcFiles: ReadonlyArray<string>;
  readonly mobileFiles: ReadonlyArray<string>;
  readonly sharedFiles: ReadonlyArray<string>;
  readonly contractTest: string;
}

export interface CrossPlatformParityReport {
  readonly level: ParityLevel;
  readonly exempted: boolean;
  readonly parityNote?: string | undefined;
  readonly matchedSurfaces: ReadonlyArray<ParitySurfaceMatch>;
  readonly warnSurfaces: ReadonlyArray<ParitySurfaceMatch>;
  readonly coupledContractTests: ReadonlyArray<string>;
  readonly pcUiFiles: ReadonlyArray<string>;
  readonly mobileUiFiles: ReadonlyArray<string>;
}

const TEST_FILE_RE = /\.(?:test|spec|browser\.test)\.[cm]?[jt]sx?$/;
const DOC_FILE_RE = /^(?:docs\/|.*\.md$)/;
const TOOLING_FILE_RE = /^(?:scripts\/|\.github\/|apps\/marketing\/)/;
const I18N_JSON_RE = /\/i18n\/translations\/[^/]+\.json$/;
const DESKTOP_ONLY_RE =
  /^(?:apps\/desktop-wails\/|apps\/desktop\/|packages\/computer-use-[^/]+\/)|(?:DesktopUpdate|desktopUpdate|SidebarUpdate|SidebarVersion|Shortcut|Tray|Window|Electron)/;
const MOBILE_NATIVE_ONLY_RE =
  /^(?:apps\/mobile\/(?:ios|android|modules|plugins|scripts)\/)|\.(?:ios|android)\.[cm]?[jt]sx?$/;
const PC_UI_RE =
  /^(?:apps\/web\/src\/components\/|packages\/botvis-web\/src\/(?:components|views)\/).*\.[jt]sx?$/;
const MOBILE_UI_RE = /^apps\/mobile\/src\/(?:components|features)\/.*\.[jt]sx?$/;

const PAIRED_SURFACES: ReadonlyArray<PairedSurfaceRule> = [
  {
    id: "model-picker",
    label: "Model Picker & Provider Routing",
    pcPattern:
      /^(?:apps\/web\/src\/components\/chat\/(?:ModelPicker|modelPicker|modelVendor)|apps\/web\/src\/components\/settings\/ProviderSettings)/,
    mobilePattern:
      /^(?:apps\/mobile\/src\/components\/(?:ComposerModel|ModelVendorIcon|ProviderIcon)|apps\/mobile\/src\/features\/threads\/(?:ThreadSettings|thread-settings-sheet)|apps\/mobile\/src\/features\/settings\/SettingsDefaultAgentRoute)/,
    sharedPattern: /^packages\/client-runtime\/src\/modelPicker\//,
    contractTest: "packages/client-runtime/src/modelPicker/relayProvider.test.ts",
  },
  {
    id: "bot-chat-and-forms",
    label: "Bot Chat, Composer & Forms",
    pcPattern:
      /^(?:packages\/botvis-web\/src\/components\/(?:BotvisBotChatView|BotvisThreadIntegration|BotFormCard)|apps\/web\/src\/components\/chat\/Composer)/,
    mobilePattern:
      /^(?:apps\/mobile\/src\/features\/threads\/(?:ThreadComposer|ComposerCommand|ThreadDetailScreen)|apps\/mobile\/src\/features\/botvis\/(?:BatchPendingSessions|BotConversations|MultiProjectComposerBar)|apps\/mobile\/src\/features\/home\/HomeScreen)/,
    sharedPattern: /^packages\/client-runtime\/src\/botFormCard\.ts$/,
    contractTest: "packages/client-runtime/src/botFormCard.test.ts",
  },
  {
    id: "app-store-and-connectors",
    label: "AI App Store, Developer Center & Connectors",
    pcPattern:
      /^packages\/botvis-web\/src\/views\/(?:BotvisBotStore|BotStoreDetail|BotvisDeveloperCenter|BotvisConnectors|botStoreInstall|developerCenter)/,
    mobilePattern:
      /^apps\/mobile\/src\/features\/botvis\/(?:BotsTabScreen|CreateBotSheet|QuickSettingsDrawer)/,
    sharedPattern: /^packages\/client-runtime\/src\/developer-center\//,
    contractTest: "packages/client-runtime/src/developer-center/index.test.ts",
  },
];

function normalizePath(file: string): string {
  return file.replaceAll("\\", "/");
}

function isIgnoredForParity(file: string): boolean {
  return (
    TEST_FILE_RE.test(file) ||
    DOC_FILE_RE.test(file) ||
    TOOLING_FILE_RE.test(file) ||
    I18N_JSON_RE.test(file) ||
    DESKTOP_ONLY_RE.test(file) ||
    MOBILE_NATIVE_ONLY_RE.test(file)
  );
}

/**
 * Classifies changed files into a 3-tier parity advisory (none/remind/warn) while
 * collecting coupled shared contract tests for behavioral enforcement.
 */
export function evaluateCrossPlatformParity(
  files: ReadonlyArray<string>,
  options?: { readonly parityNote?: string | undefined },
): CrossPlatformParityReport {
  const normalized = files.map(normalizePath).filter((file) => !isIgnoredForParity(file));
  const matchedSurfaces: ParitySurfaceMatch[] = [];
  const warnSurfaces: ParitySurfaceMatch[] = [];
  const coupledSet = new Set<string>();

  for (const rule of PAIRED_SURFACES) {
    const pcFiles = normalized.filter((file) => rule.pcPattern.test(file));
    const mobileFiles = normalized.filter((file) => rule.mobilePattern.test(file));
    const sharedFiles = normalized.filter((file) => rule.sharedPattern.test(file));
    if (pcFiles.length === 0 && mobileFiles.length === 0 && sharedFiles.length === 0) {
      continue;
    }
    const match: ParitySurfaceMatch = {
      id: rule.id,
      label: rule.label,
      pcFiles,
      mobileFiles,
      sharedFiles,
      contractTest: rule.contractTest,
    };
    matchedSurfaces.push(match);
    coupledSet.add(rule.contractTest);
    if (pcFiles.length > 0 !== mobileFiles.length > 0) {
      warnSurfaces.push(match);
    }
  }

  const pcUiFiles = normalized.filter((file) => PC_UI_RE.test(file));
  const mobileUiFiles = normalized.filter((file) => MOBILE_UI_RE.test(file));

  let level: ParityLevel = "none";
  if (warnSurfaces.length > 0) {
    level = "warn";
  } else if (pcUiFiles.length > 0 !== mobileUiFiles.length > 0) {
    level = "remind";
  }

  const parityNote = options?.parityNote?.trim() || undefined;
  return {
    level,
    exempted: Boolean(parityNote),
    ...(parityNote ? { parityNote } : {}),
    matchedSurfaces,
    warnSurfaces,
    coupledContractTests: [...coupledSet].sort(),
    pcUiFiles,
    mobileUiFiles,
  };
}

export function formatParitySummaryLines(report: CrossPlatformParityReport): ReadonlyArray<string> {
  if (report.level === "none") return [];
  if (report.exempted) {
    return [
      `  parity (${report.level}, noted): single-platform rationale recorded (${report.parityNote})`,
    ];
  }
  if (report.level === "warn") {
    const lines: string[] = [];
    for (const surface of report.warnSurfaces) {
      const changedSide = surface.pcFiles.length > 0 ? "PC" : "Mobile";
      const missingSide = surface.pcFiles.length > 0 ? "Mobile" : "PC";
      lines.push(
        `  [parity:warn] ${surface.id} (${surface.label}): ${changedSide} changed without ${missingSide}. Confirm impact or set CHECK_CHANGED_PARITY_NOTE="<reason>".`,
      );
    }
    return lines;
  }
  const changedSide = report.pcUiFiles.length > 0 ? "PC" : "Mobile";
  const missingSide = report.pcUiFiles.length > 0 ? "Mobile" : "PC";
  return [
    `  [parity:remind] ${changedSide} UI changed without ${missingSide} UI changes. Verify cross-platform impact or set CHECK_CHANGED_PARITY_NOTE="<reason>".`,
  ];
}

export function formatParityObservationJsonl(
  report: CrossPlatformParityReport,
  meta: { readonly timestampIso: string; readonly base: string; readonly ref: string },
): string {
  return `${JSON.stringify({
    timestamp: meta.timestampIso,
    base: meta.base,
    ref: meta.ref,
    level: report.level,
    exempted: report.exempted,
    parityNote: report.parityNote ?? null,
    warnSurfaces: report.warnSurfaces.map((s) => s.id),
    pcUiCount: report.pcUiFiles.length,
    mobileUiCount: report.mobileUiFiles.length,
  })}\n`;
}
