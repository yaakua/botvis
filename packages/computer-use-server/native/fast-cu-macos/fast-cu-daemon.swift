import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreImage
import Foundation
import ScreenCaptureKit
import Vision

// Clean-room native macOS Fast Computer Use daemon for Botvis.
// Speaks NDJSON over stdin/stdout (zero third-party dependencies).
// Implements:
//  - Persistent batched AX traversal (AXUIElementCopyMultipleAttributeValues, 11 attrs/IPC)
//  - AXManualAccessibility priming for Electron / Chromium / WebView apps
//  - Live ScreenCaptureKit 10fps stream + 32x20 FNV-1a dirty-tile hashing
//  - Incremental ROI Vision OCR fallback when interactive AX density < 25
//  - Bigram + control-boost Top-K candidate pruning
//  - IME-safe Unicode typing (TISSelectInputSource ASCII switch) + tile-verified scrolling
//  - Hard-coded local safety gate for credential apps and AXSecureTextField

struct WindowRecord: Codable {
    let app: String
    let bundleId: String
    let title: String
    let pid: Int32
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct UIElementRecord: Codable {
    let id: String
    let role: String
    let kind: String
    let label: String
    let source: String
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let cx: Double
    let cy: Double
    let secure: Bool
}

struct CandidateRecord: Codable {
    let cid: String
    let action: String
    let kind: String
    let label: String
    let score: Double
    let elementId: String?
    let x: Double?
    let y: Double?
    let secure: Bool
}

struct SnapshotResponse: Codable {
    let ok: Bool
    let version: Int
    let app: String
    let bundleId: String
    let pid: Int32
    let windowTitle: String
    let elapsedMs: Double
    let nodesVisited: Int
    let axCount: Int
    let ocrCount: Int
    let windows: [WindowRecord]
    let candidates: [CandidateRecord]
    let payloadBytesEstimate: Int
    let note: String?
}

struct ActionResponse: Codable {
    let ok: Bool
    let dryRun: Bool
    let blocked: Bool
    let reason: String?
    let action: String
    let verified: Bool?
    let elapsedMs: Double
}

struct CaptureJpegResponse: Codable {
    let ok: Bool
    let app: String
    let bundleId: String
    let jpegBase64: String?
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let elapsedMs: Double
    let note: String?
}

let botvisEventTag: Int64 = 0x42564355 // "BVCU"

let sensitiveBundles: Set<String> = [
    "com.1password.1password",
    "com.agilebits.onepassword7",
    "com.bitwarden.desktop",
    "com.apple.Passwords",
    "com.apple.keychainaccess",
    "com.dashlane.dashlanephonefinal",
    "com.lastpass.LastPass",
    "org.keepassxc.keepassxc",
    "in.sinew.Enpass-Desktop",
    "com.apple.SecurityAgent",
    "com.apple.LocalAuthentication.UIAgent",
]

let roleMap: [String: String] = [
    "AXButton": "button",
    "AXLink": "link",
    "AXTextField": "input",
    "AXTextArea": "textarea",
    "AXSearchField": "search",
    "AXComboBox": "combobox",
    "AXCheckBox": "checkbox",
    "AXSwitch": "switch",
    "AXRadioButton": "radio",
    "AXPopUpButton": "popup",
    "AXMenuButton": "menu_button",
    "AXMenuItem": "menu_item",
    "AXMenuBarItem": "menu",
    "AXTabButton": "tab",
    "AXTab": "tab",
    "AXDisclosureTriangle": "disclosure",
    "AXSlider": "slider",
    "AXStaticText": "text",
    "AXHeading": "heading",
    "AXRow": "row",
    "AXCell": "cell",
]

let batchAttrs: CFArray = [
    kAXRoleAttribute,
    kAXTitleAttribute,
    kAXDescriptionAttribute,
    kAXValueAttribute,
    kAXPositionAttribute,
    kAXSizeAttribute,
    kAXChildrenAttribute,
    "AXPlaceholderValue",
    kAXSubroleAttribute,
    kAXHelpAttribute,
    kAXEnabledAttribute,
] as CFArray

// MARK: - Live ScreenCaptureKit Tile-Dirty Frame Feed

final class DisplayFeed: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    static let cols = 32
    static let rows = 20
    let frame: CGRect
    private let lock = NSLock()
    private var _lastBuffer: CVPixelBuffer?
    private var _dirty = CGRect.null
    private var _touched = Set<Int>()
    private var _fingerprints: [UInt64] = []
    private var stream: SCStream?

    init(frame: CGRect) {
        self.frame = frame
    }

    func start(display: SCDisplay, excluding: [SCRunningApplication], queue: DispatchQueue) async throws {
        let cfg = SCStreamConfiguration()
        let pixelW = CGDisplayCopyDisplayMode(display.displayID)?.pixelWidth ?? display.width
        let scale = CGFloat(pixelW) / CGFloat(max(1, display.width))
        cfg.width = Int(frame.width * scale)
        cfg.height = Int(frame.height * scale)
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.showsCursor = false
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: 10)
        cfg.queueDepth = 3
        let filter = SCContentFilter(display: display, excludingApplications: excluding, exceptingWindows: [])
        let s = SCStream(filter: filter, configuration: cfg, delegate: self)
        try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        try await s.startCapture()
        stream = s
    }

    func stop() {
        let s = stream
        stream = nil
        Task { try? await s?.stopCapture() }
    }

    func markScrollCheck() {
        lock.withLock { _touched.removeAll(keepingCapacity: true) }
    }

    func movedRowRatio(in area: CGRect) -> Double {
        let touched = lock.withLock { _touched }
        let tw = frame.width / CGFloat(Self.cols)
        let th = frame.height / CGFloat(Self.rows)
        var allRows = Set<Int>()
        var hitRows = Set<Int>()
        for r in 0..<Self.rows {
            for c in 0..<Self.cols {
                let pt = CGPoint(x: frame.minX + (CGFloat(c) + 0.5) * tw, y: frame.minY + (CGFloat(r) + 0.5) * th)
                if area.contains(pt) {
                    allRows.insert(r)
                    if touched.contains(r * Self.cols + c) { hitRows.insert(r) }
                }
            }
        }
        return allRows.isEmpty ? 0 : Double(hitRows.count) / Double(allRows.count)
    }

    func consumeLatest() -> (buffer: CVPixelBuffer?, dirty: CGRect) {
        lock.withLock {
            let b = _lastBuffer
            let d = _dirty
            _dirty = .null
            return (b, d)
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let px = sampleBuffer.imageBuffer else { return }
        let w = CVPixelBufferGetWidth(px)
        let h = CVPixelBufferGetHeight(px)
        guard w > 0, h > 0 else { return }
        CVPixelBufferLockBaseAddress(px, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(px, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(px) else { return }
        let strideBytes = CVPixelBufferGetBytesPerRow(px)
        let cols = Self.cols
        let rows = Self.rows
        var hashes = [UInt64](repeating: 1469598103934665603, count: cols * rows)
        for y in Swift.stride(from: 0, to: h, by: 8) {
            let rowPtr = base.advanced(by: y * strideBytes).assumingMemoryBound(to: UInt32.self)
            let rowOffset = (y * rows / h) * cols
            for x in Swift.stride(from: 0, to: w, by: 8) {
                let idx = rowOffset + (x * cols / w)
                hashes[idx] = (hashes[idx] ^ UInt64(rowPtr[x] & 0x00F8F8F8)) &* 1099511628211
            }
        }
        let tw = frame.width / CGFloat(cols)
        let th = frame.height / CGFloat(rows)
        lock.withLock {
            _lastBuffer = px
            var dirtyBox = CGRect.null
            for i in hashes.indices where _fingerprints.isEmpty || _fingerprints[i] != hashes[i] {
                _touched.insert(i)
                let tileRect = CGRect(
                    x: frame.minX + CGFloat(i % cols) * tw,
                    y: frame.minY + CGFloat(i / cols) * th,
                    width: tw,
                    height: th
                )
                dirtyBox = dirtyBox.union(tileRect)
            }
            _fingerprints = hashes
            if !dirtyBox.isNull {
                _dirty = _dirty.union(dirtyBox)
            }
        }
    }
}

final class PerceptionEngine: @unchecked Sendable {
    private let feedQueue = DispatchQueue(label: "botvis.fastcu.feed", qos: .userInitiated)
    private var feeds: [DisplayFeed] = []
    private var streamStarted = false
    private var primedPids = Set<pid_t>()
    private var ocrCache: [UIElementRecord] = []
    private var ocrWindowKey = ""
    private var snapshotVersion = 0

    func ensureScreenStreamIfPermitted() {
        guard !streamStarted, CGPreflightScreenCaptureAccess() else { return }
        streamStarted = true
        let sem = DispatchSemaphore(value: 0)
        Task {
            defer { sem.signal() }
            do {
                let shareable = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                let excluded = shareable.applications.filter {
                    $0.processID == getpid() || sensitiveBundles.contains($0.bundleIdentifier)
                }
                var active: [DisplayFeed] = []
                for d in shareable.displays {
                    let feed = DisplayFeed(frame: CGDisplayBounds(d.displayID))
                    try await feed.start(display: d, excluding: excluded, queue: self.feedQueue)
                    active.append(feed)
                }
                self.feeds = active
            } catch {
                // Non-fatal: falls back to pure AX when ScreenCaptureKit cannot start (e.g. locked screen)
                self.streamStarted = false
            }
        }
        _ = sem.wait(timeout: .now() + 1.2)
    }

    func markScrollCheck() {
        for f in feeds { f.markScrollCheck() }
    }

    func movedRowRatio(in area: CGRect) -> Double {
        feeds.map { $0.movedRowRatio(in: area) }.max() ?? 0
    }

    func bestFeed(for rect: CGRect) -> DisplayFeed? {
        feeds.max { a, b in
            let ia = a.frame.intersection(rect)
            let ib = b.frame.intersection(rect)
            let sa = ia.isNull ? 0 : ia.width * ia.height
            let sb = ib.isNull ? 0 : ib.width * ib.height
            return sa < sb
        }
    }

    func recogniseROI(buffer: CVPixelBuffer, roiScreenRect: CGRect, displayFrame: CGRect) -> [UIElementRecord] {
        let req = VNRecognizeTextRequest()
        req.recognitionLevel = .accurate
        req.recognitionLanguages = ["zh-Hans", "en-US"]
        req.usesLanguageCorrection = false
        let norm = CGRect(
            x: (roiScreenRect.minX - displayFrame.minX) / max(1, displayFrame.width),
            y: 1 - (roiScreenRect.maxY - displayFrame.minY) / max(1, displayFrame.height),
            width: roiScreenRect.width / max(1, displayFrame.width),
            height: roiScreenRect.height / max(1, displayFrame.height)
        ).intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
        guard !norm.isEmpty else { return [] }
        req.regionOfInterest = norm
        try? VNImageRequestHandler(cvPixelBuffer: buffer).perform([req])
        var out: [UIElementRecord] = []
        for obs in req.results ?? [] {
            guard let top = obs.topCandidates(1).first, top.confidence > 0.35 else { continue }
            let bb = obs.boundingBox
            let r = CGRect(
                x: roiScreenRect.minX + bb.minX * roiScreenRect.width,
                y: roiScreenRect.minY + (1 - bb.maxY) * roiScreenRect.height,
                width: bb.width * roiScreenRect.width,
                height: bb.height * roiScreenRect.height
            )
            let clean = String(top.string.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
            guard !clean.isEmpty else { continue }
            out.append(UIElementRecord(
                id: "ocr\(out.count)",
                role: "OCRText",
                kind: "text",
                label: clean,
                source: "ocr",
                x: r.origin.x,
                y: r.origin.y,
                width: r.width,
                height: r.height,
                cx: r.midX,
                cy: r.midY,
                secure: false
            ))
        }
        return out
    }

    func snapshot(appArg: String?, goal: String, limit: Int, enableOcr: Bool) -> SnapshotResponse {
        let t0 = CFAbsoluteTimeGetCurrent()
        let windows = listVisibleWindows()
        guard let target = resolveTargetApp(requested: appArg, windows: windows) else {
            return SnapshotResponse(
                ok: false, version: snapshotVersion, app: appArg ?? "", bundleId: "", pid: 0,
                windowTitle: "", elapsedMs: elapsedMs(t0), nodesVisited: 0, axCount: 0, ocrCount: 0,
                windows: Array(windows.prefix(12)), candidates: [], payloadBytesEstimate: 0,
                note: "target_app_not_found"
            )
        }
        if sensitiveBundles.contains(target.bundleId) {
            return SnapshotResponse(
                ok: false, version: snapshotVersion, app: target.app, bundleId: target.bundleId,
                pid: target.pid, windowTitle: "", elapsedMs: elapsedMs(t0), nodesVisited: 0,
                axCount: 0, ocrCount: 0, windows: [], candidates: [], payloadBytesEstimate: 0,
                note: "blocked_sensitive_app"
            )
        }

        var (elements, visited) = readBatchedAX(pid: target.pid)
        let interactiveAxCount = elements.filter { $0.kind != "text" && $0.kind != "heading" }.count
        var ocrCount = 0

        if enableOcr, interactiveAxCount < 25, let winRect = target.frame {
            ensureScreenStreamIfPermitted()
            if let feed = bestFeed(for: winRect) {
                let (buf, dirty) = feed.consumeLatest()
                let clipped = winRect.intersection(feed.frame)
                if let buf, !clipped.isEmpty {
                    let key = "\(target.pid)|\(target.title)|\(Int(clipped.minX)),\(Int(clipped.minY)),\(Int(clipped.width))x\(Int(clipped.height))"
                    var area = dirty.isNull ? .null : dirty.insetBy(dx: -12, dy: -12).intersection(clipped)
                    if key != ocrWindowKey || (area.width * area.height > 0.5 * clipped.width * clipped.height) {
                        area = clipped
                        ocrCache = []
                        ocrWindowKey = key
                    }
                    if !area.isEmpty {
                        ocrCache.removeAll { CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height).intersects(area) }
                        ocrCache += recogniseROI(buffer: buf, roiScreenRect: area, displayFrame: feed.frame)
                    }
                    let axSnapshot = elements
                    let mergedOcr = ocrCache.filter { item in
                        let pt = CGPoint(x: item.cx, y: item.cy)
                        return !axSnapshot.contains { ax in
                            let r = CGRect(x: ax.x, y: ax.y, width: ax.width, height: ax.height)
                            return r.contains(pt) && (ax.label.contains(item.label) || item.label.contains(ax.label)) && r.height < 80
                        }
                    }
                    ocrCount = mergedOcr.count
                    elements += mergedOcr
                }
            }
        }

        let candidates = pruneCandidates(elements: elements, windows: windows, goal: goal, limit: limit)
        let summaryBytes = candidates.map { "\($0.cid) [\($0.kind)] \($0.label)" }.joined(separator: "\n").utf8.count
        snapshotVersion += 1
        let note: String? = (interactiveAxCount < 25 && ocrCount == 0)
            ? (target.bundleId == "com.apple.loginwindow" ? "screen_locked_loginwindow" : "low_ax_density_no_ocr_frame")
            : nil

        return SnapshotResponse(
            ok: true,
            version: snapshotVersion,
            app: target.app,
            bundleId: target.bundleId,
            pid: target.pid,
            windowTitle: target.title,
            elapsedMs: elapsedMs(t0),
            nodesVisited: visited,
            axCount: elements.count - ocrCount,
            ocrCount: ocrCount,
            windows: Array(windows.prefix(12)),
            candidates: candidates,
            payloadBytesEstimate: summaryBytes,
            note: note
        )
    }

    private func readBatchedAX(pid: Int32, budgetMs: Double = 250, maxNodes: Int = 3000) -> ([UIElementRecord], Int) {
        let appEl = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(appEl, 0.2)
        if primedPids.insert(pid).inserted {
            AXUIElementSetAttributeValue(appEl, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        }
        var winRef: CFTypeRef?
        var gotWin = AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &winRef) == .success
        if !gotWin { gotWin = AXUIElementCopyAttributeValue(appEl, kAXMainWindowAttribute as CFString, &winRef) == .success }
        if !gotWin {
            var winsRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute as CFString, &winsRef) == .success,
               let wins = winsRef as? [AXUIElement], let first = wins.first {
                winRef = first
                gotWin = true
            }
        }
        guard gotWin, let rootWin = winRef else { return ([], 0) }

        let deadline = CFAbsoluteTimeGetCurrent() + budgetMs / 1000.0
        var queue: [(AXUIElement, String)] = [(rootWin as! AXUIElement, "")]
        var head = 0
        var visited = 0
        var winBounds = CGRect.infinite
        var out: [UIElementRecord] = []
        var dedupe = Set<String>()

        while head < queue.count, visited < maxNodes, CFAbsoluteTimeGetCurrent() < deadline {
            let (el, parentLabel) = queue[head]
            head += 1
            visited += 1

            var valuesRef: CFArray?
            guard AXUIElementCopyMultipleAttributeValues(el, batchAttrs, [], &valuesRef) == .success,
                  let arr = valuesRef as? [Any], arr.count == 11 else { continue }

            let role = arr[0] as? String ?? ""
            // Guard against locked-screen AXApplication stubs looping endlessly
            if role == "AXApplication" && visited > 1 { continue }

            var rect = CGRect.zero
            if CFGetTypeID(arr[4] as CFTypeRef) == AXValueGetTypeID() {
                AXValueGetValue(arr[4] as! AXValue, .cgPoint, &rect.origin)
            }
            if CFGetTypeID(arr[5] as CFTypeRef) == AXValueGetTypeID() {
                AXValueGetValue(arr[5] as! AXValue, .cgSize, &rect.size)
            }
            if role == "AXWindow", winBounds.isInfinite, rect.width > 0, rect.height > 0 {
                winBounds = rect
            }
            if rect.width > 0, rect.height > 0, !winBounds.isInfinite, !rect.intersects(winBounds) {
                continue
            }

            func str(_ idx: Int) -> String {
                ((arr[idx] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            }

            let secure = str(8) == "AXSecureTextField"
            let enabled = (arr[10] as? NSNumber)?.boolValue ?? true
            var label = [str(1), str(2), str(9)].first(where: { !$0.isEmpty }) ?? ""
            if label.isEmpty { label = str(7) }
            if label.isEmpty, !secure { label = str(3) }

            if let kind = roleMap[role], enabled, rect.width >= 4, rect.height >= 4 {
                if label.isEmpty, ["input", "textarea", "search", "combobox"].contains(kind) {
                    label = secure ? "password" : "unnamed_\(kind)"
                }
                let center = CGPoint(x: rect.midX, y: rect.midY)
                let inBounds = winBounds.isInfinite || winBounds.contains(center)
                if !label.isEmpty, inBounds, !(kind == "text" && label == parentLabel) {
                    let clean = String(label.replacingOccurrences(of: "\n", with: " ").prefix(80))
                    let key = "\(kind)|\(clean)|\(Int(center.x / 8))|\(Int(center.y / 8))"
                    if dedupe.insert(key).inserted {
                        out.append(UIElementRecord(
                            id: "e\(out.count)",
                            role: role,
                            kind: kind,
                            label: clean,
                            source: "ax",
                            x: rect.origin.x,
                            y: rect.origin.y,
                            width: rect.width,
                            height: rect.height,
                            cx: center.x,
                            cy: center.y,
                            secure: secure
                        ))
                    }
                }
            }

            if let kids = arr[6] as? [AXUIElement] {
                for k in kids { queue.append((k, label)) }
            }
        }
        return (out, visited)
    }

    func captureWindowJpeg(appArg: String?, maxSide: Double = 1280) -> CaptureJpegResponse {
        let t0 = CFAbsoluteTimeGetCurrent()
        let windows = listVisibleWindows()
        guard let target = resolveTargetApp(requested: appArg, windows: windows) else {
            return CaptureJpegResponse(
                ok: false, app: appArg ?? "", bundleId: "", jpegBase64: nil,
                x: 0, y: 0, width: 0, height: 0, elapsedMs: elapsedMs(t0), note: "target_app_not_found"
            )
        }
        if sensitiveBundles.contains(target.bundleId) {
            return CaptureJpegResponse(
                ok: false, app: target.app, bundleId: target.bundleId, jpegBase64: nil,
                x: 0, y: 0, width: 0, height: 0, elapsedMs: elapsedMs(t0), note: "blocked_sensitive_app"
            )
        }
        guard let winRect = target.frame, target.bundleId != "com.apple.loginwindow" else {
            return CaptureJpegResponse(
                ok: false, app: target.app, bundleId: target.bundleId, jpegBase64: nil,
                x: 0, y: 0, width: 0, height: 0, elapsedMs: elapsedMs(t0), note: "no_screen_frame"
            )
        }
        ensureScreenStreamIfPermitted()
        guard let feed = bestFeed(for: winRect) else {
            return CaptureJpegResponse(
                ok: false, app: target.app, bundleId: target.bundleId, jpegBase64: nil,
                x: 0, y: 0, width: 0, height: 0, elapsedMs: elapsedMs(t0), note: "no_screen_frame"
            )
        }
        let (maybeBuf, _) = feed.consumeLatest()
        let clipped = winRect.intersection(feed.frame)
        guard let px = maybeBuf, !clipped.isEmpty else {
            return CaptureJpegResponse(
                ok: false, app: target.app, bundleId: target.bundleId, jpegBase64: nil,
                x: 0, y: 0, width: 0, height: 0, elapsedMs: elapsedMs(t0), note: "no_screen_frame"
            )
        }
        let scaleFactor = CGFloat(CVPixelBufferGetWidth(px)) / max(1, feed.frame.width)
        let bufHeight = CGFloat(CVPixelBufferGetHeight(px))
        let cropRect = CGRect(
            x: (clipped.minX - feed.frame.minX) * scaleFactor,
            y: bufHeight - (clipped.maxY - feed.frame.minY) * scaleFactor,
            width: clipped.width * scaleFactor,
            height: clipped.height * scaleFactor
        )
        let resizeScale = min(1.0, CGFloat(max(64.0, maxSide)) / max(1.0, max(cropRect.width, cropRect.height)))
        let img = CIImage(cvPixelBuffer: px)
            .cropped(to: cropRect)
            .transformed(by: CGAffineTransform(translationX: -cropRect.minX, y: -cropRect.minY))
            .transformed(by: CGAffineTransform(scaleX: resizeScale, y: resizeScale))
        guard let cs = CGColorSpace(name: CGColorSpace.sRGB),
              let jpeg = CIContext().jpegRepresentation(
                of: img,
                colorSpace: cs,
                options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.7]
              ) else {
            return CaptureJpegResponse(
                ok: false, app: target.app, bundleId: target.bundleId, jpegBase64: nil,
                x: clipped.origin.x, y: clipped.origin.y, width: clipped.width, height: clipped.height,
                elapsedMs: elapsedMs(t0), note: "jpeg_encode_failed"
            )
        }
        return CaptureJpegResponse(
            ok: true, app: target.app, bundleId: target.bundleId,
            jpegBase64: jpeg.base64EncodedString(),
            x: clipped.origin.x, y: clipped.origin.y, width: clipped.width, height: clipped.height,
            elapsedMs: elapsedMs(t0), note: nil
        )
    }
}

// MARK: - Helpers & Candidate Pruning

func elapsedMs(_ t0: Double) -> Double {
    ((CFAbsoluteTimeGetCurrent() - t0) * 1000 * 100).rounded() / 100
}

func normalizeText(_ s: String) -> String {
    let scalars = s.lowercased().unicodeScalars.filter {
        CharacterSet.alphanumerics.contains($0) || ($0.value >= 0x4E00 && $0.value <= 0x9FFF)
    }
    return String(String.UnicodeScalarView(scalars))
}

func bigrams(_ s: String) -> Set<String> {
    let chars = Array(normalizeText(s))
    if chars.isEmpty { return [] }
    if chars.count == 1 { return [String(chars[0])] }
    var out = Set<String>()
    out.reserveCapacity(chars.count - 1)
    for i in 0..<(chars.count - 1) { out.insert(String([chars[i], chars[i + 1]])) }
    return out
}

func scoreOverlap(_ goal: String, _ label: String) -> Double {
    let g = bigrams(goal)
    let l = bigrams(label)
    if g.isEmpty || l.isEmpty { return 0 }
    let hits = Double(g.intersection(l).count)
    return hits == 0 ? 0 : hits / Double(min(g.count, l.count)) + 0.2
}

func listVisibleWindows() -> [WindowRecord] {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[CFString: Any]] else {
        return []
    }
    var out: [WindowRecord] = []
    for entry in list {
        guard (entry[kCGWindowLayer] as? Int) == 0,
              let pid = entry[kCGWindowOwnerPID] as? Int32,
              let rawBounds = entry[kCGWindowBounds],
              let rect = CGRect(dictionaryRepresentation: rawBounds as! CFDictionary),
              rect.width > 80, rect.height > 60 else { continue }
        let running = NSRunningApplication(processIdentifier: pid)
        let bundleId = running?.bundleIdentifier ?? ""
        let appName = (entry[kCGWindowOwnerName] as? String) ?? running?.localizedName ?? "Unknown"
        let title = sensitiveBundles.contains(bundleId) ? "" : ((entry[kCGWindowName] as? String) ?? "")
        out.append(WindowRecord(app: appName, bundleId: bundleId, title: title, pid: pid, x: rect.origin.x, y: rect.origin.y, width: rect.width, height: rect.height))
    }
    return out
}

func resolveTargetApp(requested: String?, windows: [WindowRecord]) -> (pid: Int32, app: String, bundleId: String, title: String, frame: CGRect?)? {
    if let req = requested?.trimmingCharacters(in: .whitespacesAndNewlines), !req.isEmpty {
        let low = req.lowercased()
        if let w = windows.first(where: { $0.app.lowercased() == low || $0.bundleId.lowercased() == low })
            ?? windows.first(where: { $0.app.lowercased().contains(low) || $0.bundleId.lowercased().contains(low) }) {
            return (w.pid, w.app, w.bundleId, w.title, CGRect(x: w.x, y: w.y, width: w.width, height: w.height))
        }
        if let running = NSWorkspace.shared.runningApplications.first(where: {
            ($0.localizedName ?? "").lowercased().contains(low) || ($0.bundleIdentifier ?? "").lowercased().contains(low)
        }) {
            return (running.processIdentifier, running.localizedName ?? req, running.bundleIdentifier ?? "", "", nil)
        }
        return nil
    }
    if let front = NSWorkspace.shared.frontmostApplication {
        let pid = front.processIdentifier
        let w = windows.first(where: { $0.pid == pid })
        return (pid, front.localizedName ?? "Frontmost", front.bundleIdentifier ?? "", w?.title ?? "", w.map { CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height) })
    }
    return windows.first.map { ($0.pid, $0.app, $0.bundleId, $0.title, CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height)) }
}

func pruneCandidates(elements: [UIElementRecord], windows: [WindowRecord], goal: String, limit: Int = 40) -> [CandidateRecord] {
    let interactiveByLabel = Dictionary(grouping: elements.filter { $0.kind != "text" && $0.kind != "heading" }, by: { $0.label })
    let filtered = elements.filter { el in
        guard el.kind == "text", let same = interactiveByLabel[el.label] else { return true }
        return !same.contains { abs($0.cy - el.cy) < max($0.height, el.height) }
    }
    let scored = filtered.enumerated().map { idx, el -> (Double, Int, UIElementRecord) in
        let boost = (el.kind != "text" && el.kind != "heading") ? 0.15 : 0.0
        let overlap = goal.isEmpty ? 0.0 : scoreOverlap(goal, el.label)
        return (overlap + boost, idx, el)
    }
    let top = scored.sorted { $0.0 != $1.0 ? $0.0 > $1.0 : $0.1 < $1.1 }.prefix(limit)
    // Number repeated labels so decision models can distinguish duplicates
    var totalCounts: [String: Int] = [:]
    for item in top { totalCounts["\(item.2.kind)|\(item.2.label)", default: 0] += 1 }
    var seenCounts: [String: Int] = [:]
    var out: [CandidateRecord] = []
    for (idx, item) in top.enumerated() {
        let el = item.2
        let k = "\(el.kind)|\(el.label)"
        var label = el.label
        if (totalCounts[k] ?? 1) > 1 {
            seenCounts[k, default: 0] += 1
            label += " (#\(seenCounts[k]!))"
        }
        out.append(CandidateRecord(
            cid: "c\(idx + 1)", action: "click", kind: el.kind, label: label,
            score: (item.0 * 1000).rounded() / 1000, elementId: el.id, x: el.cx, y: el.cy, secure: el.secure
        ))
    }
    for w in windows.prefix(6) {
        let s = goal.isEmpty ? 0.0 : scoreOverlap(goal, w.app + " " + w.title)
        out.append(CandidateRecord(
            cid: "w\(out.count + 1)", action: "focus_window", kind: "window",
            label: "\(w.app)\(w.title.isEmpty ? "" : " - \(w.title)")",
            score: (s * 1000).rounded() / 1000, elementId: nil, x: nil, y: nil, secure: false
        ))
    }
    return out
}

// MARK: - Native Action Driver

let keyCodes: [String: Int] = [
    "return": kVK_Return, "enter": kVK_Return, "tab": kVK_Tab, "space": kVK_Space,
    "delete": kVK_Delete, "backspace": kVK_Delete, "escape": kVK_Escape, "esc": kVK_Escape,
    "up": kVK_UpArrow, "down": kVK_DownArrow, "left": kVK_LeftArrow, "right": kVK_RightArrow,
    "pageup": kVK_PageUp, "pagedown": kVK_PageDown, "home": kVK_Home, "end": kVK_End,
    "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket, "=": kVK_ANSI_Equal, "-": kVK_ANSI_Minus,
    ",": kVK_ANSI_Comma, ".": kVK_ANSI_Period, "/": kVK_ANSI_Slash,
    "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E,
    "f": kVK_ANSI_F, "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J,
    "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O,
    "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T,
    "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y,
    "z": kVK_ANSI_Z, "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3,
    "4": kVK_ANSI_4, "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
]

func postTagged(_ ev: CGEvent?) {
    ev?.setIntegerValueField(.eventSourceUserData, value: botvisEventTag)
    ev?.post(tap: .cghidEventTap)
}

func focusedFieldIsSecure() -> Bool {
    var focused: CFTypeRef?
    guard AXUIElementCopyAttributeValue(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute as CFString, &focused) == .success,
          let el = focused else { return false }
    var subrole: CFTypeRef?
    return AXUIElementCopyAttributeValue(el as! AXUIElement, kAXSubroleAttribute as CFString, &subrole) == .success
        && (subrole as? String) == "AXSecureTextField"
}

func focusedElementFrame() -> CGRect? {
    var focused: CFTypeRef?
    var posRef: CFTypeRef?
    var sizeRef: CFTypeRef?
    var origin = CGPoint.zero
    var size = CGSize.zero
    let sys = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(sys, 0.25)
    guard AXUIElementCopyAttributeValue(sys, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
          let el = focused, CFGetTypeID(el) == AXUIElementGetTypeID() else { return nil }
    let axEl = el as! AXUIElement
    guard AXUIElementCopyAttributeValue(axEl, kAXPositionAttribute as CFString, &posRef) == .success,
          AXUIElementCopyAttributeValue(axEl, kAXSizeAttribute as CFString, &sizeRef) == .success,
          let pos = posRef, let sz = sizeRef,
          AXValueGetValue(pos as! AXValue, .cgPoint, &origin),
          AXValueGetValue(sz as! AXValue, .cgSize, &size),
          size.width > 0, size.height > 0 else { return nil }
    return CGRect(origin: origin, size: size)
}

func performClick(x: Double, y: Double, doubleClick: Bool) -> Bool {
    let src = CGEventSource(stateID: .combinedSessionState)
    let target = CGPoint(x: x, y: y)
    let start = CGEvent(source: nil)?.location ?? target
    for step in 1...4 {
        let t = 1 - pow(1 - Double(step) / 4.0, 3)
        let cur = CGPoint(x: start.x + (target.x - start.x) * t, y: start.y + (target.y - start.y) * t)
        let mv = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: cur, mouseButton: .left)
        mv?.flags = []
        postTagged(mv)
        usleep(7_000)
    }
    let clicks = doubleClick ? 2 : 1
    for n in 1...clicks {
        for kind in [CGEventType.leftMouseDown, .leftMouseUp] {
            let ev = CGEvent(mouseEventSource: src, mouseType: kind, mouseCursorPosition: target, mouseButton: .left)
            ev?.flags = []
            ev?.setIntegerValueField(.mouseEventClickState, value: Int64(n))
            postTagged(ev)
            if kind == .leftMouseDown { usleep(14_000) }
        }
        if n < clicks { usleep(25_000) }
    }
    return true
}

func performKeyCombo(key: String, modifiers: [String]) -> Bool {
    guard let code = keyCodes[key.lowercased()] else { return false }
    let src = CGEventSource(stateID: .combinedSessionState)
    var flags: CGEventFlags = []
    for m in modifiers {
        switch m.lowercased() {
        case "cmd", "command", "super": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "alt", "option": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        default: return false
        }
    }
    let down = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(code), keyDown: true)
    down?.flags = flags
    postTagged(down)
    usleep(12_000)
    let up = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(code), keyDown: false)
    up?.flags = flags
    postTagged(up)
    return true
}

func performImeSafeType(_ text: String) -> Bool {
    if focusedFieldIsSecure() { return false }
    let src = CGEventSource(stateID: .combinedSessionState)
    let previousSource: TISInputSource? = {
        guard let cur = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
              let ascii = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue() else { return nil }
        if CFEqual(cur, ascii) { return nil }
        TISSelectInputSource(ascii)
        usleep(25_000)
        return cur
    }()
    defer {
        if let prev = previousSource { TISSelectInputSource(prev) }
    }
    for (idx, line) in text.components(separatedBy: "\n").enumerated() {
        if idx > 0 { _ = performKeyCombo(key: "return", modifiers: ["shift"]) }
        var chunk: [UniChar] = []
        func flush() {
            guard !chunk.isEmpty else { return }
            for isDown in [true, false] {
                let ev = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: isDown)
                ev?.flags = []
                ev?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
                postTagged(ev)
            }
            chunk.removeAll(keepingCapacity: true)
            usleep(8_000)
        }
        for ch in line {
            let utf16 = Array(String(ch).utf16)
            if chunk.count + utf16.count > 16 { flush() }
            chunk += utf16
        }
        flush()
    }
    return true
}

func performOpenApp(_ appName: String) -> Bool {
    let low = appName.lowercased()
    if let running = NSWorkspace.shared.runningApplications.first(where: {
        ($0.localizedName ?? "").lowercased() == low || ($0.bundleIdentifier ?? "").lowercased() == low
    }) {
        return running.activate(options: [.activateAllWindows])
    }
    let dirs = ["/Applications", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"]
    for dir in dirs {
        guard let items = try? FileManager.default.contentsOfDirectory(atPath: dir) else { continue }
        for item in items where item.hasSuffix(".app") {
            let stem = String(item.dropLast(4))
            if stem.lowercased() == low || stem.lowercased().contains(low) {
                let url = URL(fileURLWithPath: dir).appendingPathComponent(item)
                let cfg = NSWorkspace.OpenConfiguration()
                cfg.activates = true
                NSWorkspace.shared.openApplication(at: url, configuration: cfg)
                return true
            }
        }
    }
    return false
}

func performOpenUrl(_ rawUrl: String) -> Bool {
    guard let url = URL(string: rawUrl),
          let scheme = url.scheme?.lowercased(),
          ["http", "https", "mailto", "lark"].contains(scheme) else { return false }
    return NSWorkspace.shared.open(url)
}

func emit<T: Encodable>(_ value: T) {
    if let data = try? JSONEncoder().encode(value), let str = String(data: data, encoding: .utf8) {
        print(str)
        fflush(stdout)
    }
}

// MARK: - Main NDJSON Loop

let engine = PerceptionEngine()

while let line = readLine() {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }
    guard let data = trimmed.data(using: .utf8),
          let req = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let cmd = req["cmd"] as? String else {
        print("{\"ok\":false,\"error\":\"invalid_json\"}")
        fflush(stdout)
        continue
    }

    let t0 = CFAbsoluteTimeGetCurrent()
    switch cmd {
    case "ping":
        let ax = AXIsProcessTrusted()
        let screen = CGPreflightScreenCaptureAccess()
        print("{\"ok\":true,\"axTrusted\":\(ax ? "true" : "false"),\"screenCapture\":\(screen ? "true" : "false"),\"elapsedMs\":\(String(format: "%.2f", elapsedMs(t0)))}")
        fflush(stdout)

    case "snapshot":
        let appArg = req["app"] as? String
        let goal = (req["goal"] as? String) ?? ""
        let limit = (req["limit"] as? Int) ?? 40
        let enableOcr = (req["enableOcr"] as? Bool) ?? true
        emit(engine.snapshot(appArg: appArg, goal: goal, limit: limit, enableOcr: enableOcr))

    case "capture_window_jpeg":
        let appArg = req["app"] as? String
        let maxSide = (req["maxSide"] as? Double) ?? 1280
        emit(engine.captureWindowJpeg(appArg: appArg, maxSide: maxSide))

    case "act":
        let dryRun = (req["dryRun"] as? Bool) ?? false
        let action = (req["action"] as? String) ?? ""
        let bundleId = (req["bundleId"] as? String) ?? ""
        let secure = (req["secure"] as? Bool) ?? false

        if sensitiveBundles.contains(bundleId) || secure {
            emit(ActionResponse(ok: false, dryRun: dryRun, blocked: true, reason: "hard_gate: sensitive app or secure field", action: action, verified: false, elapsedMs: elapsedMs(t0)))
            continue
        }
        if dryRun {
            emit(ActionResponse(ok: true, dryRun: true, blocked: false, reason: nil, action: action, verified: true, elapsedMs: elapsedMs(t0)))
            continue
        }

        var ok = false
        var verified: Bool? = nil
        switch action {
        case "open_app":
            if let name = req["app"] as? String { ok = performOpenApp(name) }
        case "focus_window":
            if let name = req["app"] as? String { ok = performOpenApp(name) }
        case "open_url":
            if let url = req["url"] as? String { ok = performOpenUrl(url) }
        case "click":
            if let x = req["x"] as? Double, let y = req["y"] as? Double {
                let doubleClick = (req["double"] as? Bool) ?? false
                let expectFocus = (req["expectFocus"] as? Bool) ?? false
                if expectFocus {
                    let before = focusedElementFrame()
                    let targetPt = CGPoint(x: x, y: y)
                    var landed = false
                    for attempt in 0..<2 {
                        ok = performClick(x: x, y: y, doubleClick: doubleClick)
                        if !ok { break }
                        let deadline = CFAbsoluteTimeGetCurrent() + 0.35
                        while CFAbsoluteTimeGetCurrent() < deadline {
                            guard let now = focusedElementFrame() else { break }
                            if now.insetBy(dx: -8, dy: -8).contains(targetPt) || (before != nil && now != before) {
                                landed = true
                                break
                            }
                            usleep(25_000)
                        }
                        if landed || focusedElementFrame() == nil || attempt == 1 { break }
                    }
                    verified = landed || focusedElementFrame() == nil
                } else {
                    ok = performClick(x: x, y: y, doubleClick: doubleClick)
                }
            }
        case "key_combo":
            if let key = req["key"] as? String {
                ok = performKeyCombo(key: key, modifiers: (req["modifiers"] as? [String]) ?? [])
            }
        case "type_text":
            if let text = req["text"] as? String { ok = performImeSafeType(text) }
        case "scroll":
            let delta = (req["amount"] as? Int) ?? 6
            let dir = (req["direction"] as? String) ?? "down"
            let signed = (dir == "up" || dir == "left") ? delta : -delta
            let pt = CGPoint(x: (req["x"] as? Double) ?? 640, y: (req["y"] as? Double) ?? 420)
            let src = CGEventSource(stateID: .combinedSessionState)
            engine.markScrollCheck()
            let mv = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left)
            postTagged(mv)
            usleep(20_000)
            for _ in 0..<6 {
                let ev = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 1, wheel1: Int32(signed * 14), wheel2: 0, wheel3: 0)
                ev?.location = pt
                postTagged(ev)
                usleep(10_000)
            }
            usleep(120_000)
            let ratio = engine.movedRowRatio(in: CGRect(x: pt.x - 250, y: pt.y - 250, width: 500, height: 500))
            verified = ratio > 0.2
            ok = true
        default:
            ok = false
        }
        emit(ActionResponse(ok: ok, dryRun: false, blocked: false, reason: ok ? nil : "action_failed_or_unsupported", action: action, verified: verified, elapsedMs: elapsedMs(t0)))

    case "quit":
        exit(0)

    default:
        print("{\"ok\":false,\"error\":\"unknown_cmd\"}")
        fflush(stdout)
    }
}
