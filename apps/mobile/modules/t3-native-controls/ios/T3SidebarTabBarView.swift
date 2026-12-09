import ExpoModulesCore
import UIKit

private final class WorkspaceTabBar: UITabBar {
  var onContentLayout: ((CGRect) -> Void)?

  override func layoutSubviews() {
    super.layoutSubviews()
    // iOS 26.6 doesn't copy item identifiers onto its tab buttons; the bar holds no other controls.
    let identified = tabButtons(in: self) { $0.accessibilityIdentifier?.hasPrefix("workspace-tab-") == true }
    let candidates = identified.isEmpty ? tabButtons(in: self) { _ in true } : identified
    // Pressing a tab adds a magnified copy of the row for the glass lens, without identifiers.
    // Sizing compose from it leaves compose enlarged until the bar lays out again.
    // The copy is many points larger; the tolerance only absorbs conversion rounding.
    let buttons = candidates.filter {
      let size = convert($0.bounds, from: $0).size
      return abs(size.width - $0.bounds.width) < 1 && abs(size.height - $0.bounds.height) < 1
    }
    let row = buttons.reduce(CGRect.null) { $0.union(convert($1.bounds, from: $1)) }
    if !row.isNull { onContentLayout?(row) }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    invalidateIntrinsicContentSize()
  }

  private func tabButtons(in view: UIView, matching match: (UIView) -> Bool) -> [UIView] {
    view.subviews.filter { !$0.isHidden }.flatMap { subview in
      if subview is UIControl, match(subview) { return [subview] }
      return tabButtons(in: subview, matching: match)
    }
  }
}

final class T3SidebarTabBarView: ExpoView, UITabBarDelegate {
  let onSelectionChange = EventDispatcher()
  let onCompose = EventDispatcher()
  private let tabBar = WorkspaceTabBar()
  private let composeButton = UIButton(type: .system)
  private lazy var tabBarTrailing = tabBar.trailingAnchor.constraint(equalTo: trailingAnchor)
  private var itemsByTab: [String: UITabBarItem] = [:]
  var tabs = ["bots", "projects", "threads", "schedules", "settings"] {
    didSet { if tabs != oldValue { updateItems() } }
  }
  var tabLabels: [String: String] = [:] {
    didSet {
      if tabLabels != oldValue {
        for (tab, item) in itemsByTab {
          if let label = tabLabels[tab], !label.isEmpty {
            item.accessibilityLabel = label
          }
        }
      }
    }
  }
  var tabBadgeTexts: [String: String] = [:] {
    didSet {
      if tabBadgeTexts != oldValue {
        updateBadges()
      }
    }
  }
  var tabBadgeColors: [String: String] = [:] {
    didSet {
      if tabBadgeColors != oldValue {
        updateBadges()
      }
    }
  }
  var selectedTab = "bots" { didSet { updateSelection() } }
  var selectedColor: UIColor = .systemBlue { didSet { tabBar.tintColor = selectedColor } }
  var compact = false {
    didSet {
      tabBarTrailing.constant = showsCompose ? (compact ? -64 : -76) : 0
      tabBar.setNeedsLayout()
    }
  }
  var showsCompose = false {
    didSet {
      composeButton.isHidden = !showsCompose
      tabBarTrailing.constant = showsCompose ? (compact ? -64 : -76) : 0
      setNeedsLayout()
      // JS moves this view's edge by the same amount, so the bar keeps its frame and won't lay
      // itself out; compose is placed only from that layout.
      tabBar.setNeedsLayout()
    }
  }
  var appearance = "light" {
    didSet { overrideUserInterfaceStyle = appearance == "dark" ? .dark : .light }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    tabBar.itemPositioning = .fill
    // iPad's regular bar uses a compressed inline row even with fill positioning.
    // This floating sidebar control needs the same full-size items as a phone bar.
    if #available(iOS 17.0, *) {
      tabBar.traitOverrides.horizontalSizeClass = .compact
    }
    tabBar.delegate = self
    tabBar.translatesAutoresizingMaskIntoConstraints = false
    addSubview(tabBar)
    NSLayoutConstraint.activate([
      tabBar.leadingAnchor.constraint(equalTo: leadingAnchor),
      tabBarTrailing,
      tabBar.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
    // UIKit's floating row changes with window geometry. Follow its laid-out items
    // instead of estimating their position from a second set of safe-area updates.
    tabBar.onContentLayout = { [weak self] frame in self?.layoutCompose(alongside: frame) }
    composeButton.accessibilityLabel = "New chat"
    composeButton.addAction(UIAction { [weak self] _ in self?.onCompose() }, for: .touchUpInside)
    composeButton.isHidden = true
    addSubview(composeButton)
    configureCompose()
    prepareItems()
    updateItems()
  }

  private func configureCompose() {
    var configuration: UIButton.Configuration
    if #available(iOS 26.0, *) {
      configuration = .glass()
    } else {
      configuration = .gray()
    }
    configuration.cornerStyle = .capsule
    configuration.baseForegroundColor = .label
    configuration.image = tabIcon(UIImage(systemName: "square.and.pencil"))
    composeButton.configuration = configuration
  }

  private func prepareItems() {
    let labels = ["bots": "Bots", "projects": "Projects", "threads": "Sessions", "schedules": "Schedules", "settings": "Settings"]
    let symbols = ["bots": "cpu", "projects": "folder", "threads": "text.bubble", "schedules": "calendar.badge.clock", "settings": "gearshape"]
    for (tab, label) in labels {
      let item: UITabBarItem
      if tab == "bots" || tab == "projects" || tab == "threads" {
        item = UITabBarItem(
          title: nil,
          image: Self.renderBotvisTabIcon(tab: tab, selected: false),
          selectedImage: Self.renderBotvisTabIcon(tab: tab, selected: true)
        )
      } else {
        let icon = UIImage(systemName: symbols[tab] ?? "circle")
        item = UITabBarItem(title: nil, image: tabIcon(icon), tag: 0)
      }
      item.accessibilityLabel = tabLabels[tab] ?? label
      item.accessibilityIdentifier = "workspace-tab-\(tab)"
      itemsByTab[tab] = item
    }
  }

  /// Renders the unified Botvis capsule-and-vermilion tab icon family at 28x28pt.
  /// Selected icons use original colors (obsidian squircle + warm ivory + vermilion pill);
  /// unselected icons use template rendering so UIKit tints them cleanly in light/dark mode.
  private static func renderBotvisTabIcon(tab: String, selected: Bool) -> UIImage {
    let canvas = CGSize(width: 28, height: 28)
    let format = UIGraphicsImageRendererFormat()
    format.opaque = false
    let renderer = UIGraphicsImageRenderer(size: canvas, format: format)

    let obsidian = UIColor(red: 0x17 / 255.0, green: 0x17 / 255.0, blue: 0x1A / 255.0, alpha: 1.0)
    let obsidianEye = UIColor(red: 0x17 / 255.0, green: 0x17 / 255.0, blue: 0x19 / 255.0, alpha: 1.0)
    let ivory = UIColor(red: 0xF6 / 255.0, green: 0xF5 / 255.0, blue: 0xF0 / 255.0, alpha: 1.0)
    let vermilion = UIColor(red: 0xFF / 255.0, green: 0x4F / 255.0, blue: 0x24 / 255.0, alpha: 1.0)
    let rim = UIColor.white.withAlphaComponent(0.14)

    let image = renderer.image { context in
      let cg = context.cgContext
      // Map 1024x1024 design space into a centered 26x26pt optical box inside 28x28pt canvas.
      cg.translateBy(x: 1.0, y: 1.0)
      let s: CGFloat = 26.0 / 1024.0
      cg.scaleBy(x: s, y: s)

      if selected {
        // Shared obsidian squircle container matching BotvisLogoMark
        let bgRect = CGRect(x: 44, y: 44, width: 936, height: 936)
        let bgPath = UIBezierPath(roundedRect: bgRect, cornerRadius: 224)
        obsidian.setFill()
        bgPath.fill()
        rim.setStroke()
        bgPath.lineWidth = 18
        bgPath.stroke()

        if tab == "bots" {
          // Exact Botvis App Icon
          ivory.setFill()
          UIBezierPath(roundedRect: CGRect(x: 164, y: 292, width: 696, height: 440), cornerRadius: 220).fill()
          obsidianEye.setFill()
          UIBezierPath(ovalIn: CGRect(x: 296, y: 416, width: 192, height: 192)).fill()
          vermilion.setFill()
          UIBezierPath(roundedRect: CGRect(x: 570, y: 382, width: 124, height: 260), cornerRadius: 62).fill()
        } else if tab == "projects" {
          // Botvis-style rounded folder with dot + vermilion pill
          let folder = Self.folderPath(x: 214, y: 254, width: 596, height: 516, tabWidth: 274, tabHeight: 88, radius: 104)
          ivory.setFill()
          folder.fill()
          obsidianEye.setFill()
          UIBezierPath(ovalIn: CGRect(x: 318, y: 522, width: 108, height: 108)).fill()
          vermilion.setFill()
          UIBezierPath(roundedRect: CGRect(x: 478, y: 522, width: 218, height: 108), cornerRadius: 54).fill()
        } else {
          // Botvis-style rounded chat bubble with dot + vermilion pill
          let bubble = Self.chatBubblePath(x: 190, y: 246, width: 644, height: 448, tailDrop: 104, radius: 162)
          ivory.setFill()
          bubble.fill()
          obsidianEye.setFill()
          UIBezierPath(ovalIn: CGRect(x: 312, y: 412, width: 116, height: 116)).fill()
          vermilion.setFill()
          UIBezierPath(roundedRect: CGRect(x: 484, y: 412, width: 218, height: 116), cornerRadius: 58).fill()
        }
      } else {
        UIColor.black.setStroke()
        UIColor.black.setFill()

        if tab == "bots" {
          let outline = UIBezierPath(roundedRect: CGRect(x: 92, y: 92, width: 840, height: 840), cornerRadius: 212)
          outline.lineWidth = 76
          outline.stroke()
          UIBezierPath(ovalIn: CGRect(x: 298, y: 424, width: 176, height: 176)).fill()
          UIBezierPath(roundedRect: CGRect(x: 564, y: 390, width: 116, height: 244), cornerRadius: 58).fill()
        } else if tab == "projects" {
          let folder = Self.folderPath(x: 136, y: 190, width: 752, height: 644, tabWidth: 344, tabHeight: 108, radius: 122)
          folder.lineWidth = 76
          folder.lineJoinStyle = .round
          folder.stroke()
          UIBezierPath(ovalIn: CGRect(x: 300, y: 522, width: 108, height: 108)).fill()
          UIBezierPath(roundedRect: CGRect(x: 466, y: 522, width: 244, height: 108), cornerRadius: 54).fill()
        } else {
          let bubble = Self.chatBubblePath(x: 126, y: 162, width: 772, height: 568, tailDrop: 128, radius: 166)
          bubble.lineWidth = 76
          bubble.lineJoinStyle = .round
          bubble.stroke()
          UIBezierPath(ovalIn: CGRect(x: 306, y: 390, width: 116, height: 116)).fill()
          UIBezierPath(roundedRect: CGRect(x: 482, y: 390, width: 234, height: 116), cornerRadius: 58).fill()
        }
      }
    }

    return image.withRenderingMode(selected ? .alwaysOriginal : .alwaysTemplate)
  }

  private static func folderPath(
    x: CGFloat,
    y: CGFloat,
    width: CGFloat,
    height: CGFloat,
    tabWidth: CGFloat,
    tabHeight: CGFloat,
    radius: CGFloat
  ) -> UIBezierPath {
    let path = UIBezierPath()
    let maxX = x + width
    let maxY = y + height
    let bodyTop = y + tabHeight
    let shoulderStart = x + tabWidth - 52
    let shoulderEnd = x + tabWidth + 28

    path.move(to: CGPoint(x: x, y: y + radius))
    path.addQuadCurve(to: CGPoint(x: x + radius, y: y), controlPoint: CGPoint(x: x, y: y))
    path.addLine(to: CGPoint(x: shoulderStart, y: y))
    path.addCurve(
      to: CGPoint(x: shoulderEnd, y: bodyTop),
      controlPoint1: CGPoint(x: shoulderStart + 36, y: y),
      controlPoint2: CGPoint(x: shoulderEnd - 36, y: bodyTop)
    )
    path.addLine(to: CGPoint(x: maxX - radius, y: bodyTop))
    path.addQuadCurve(to: CGPoint(x: maxX, y: bodyTop + radius), controlPoint: CGPoint(x: maxX, y: bodyTop))
    path.addLine(to: CGPoint(x: maxX, y: maxY - radius))
    path.addQuadCurve(to: CGPoint(x: maxX - radius, y: maxY), controlPoint: CGPoint(x: maxX, y: maxY))
    path.addLine(to: CGPoint(x: x + radius, y: maxY))
    path.addQuadCurve(to: CGPoint(x: x, y: maxY - radius), controlPoint: CGPoint(x: x, y: maxY))
    path.close()
    return path
  }

  private static func chatBubblePath(
    x: CGFloat,
    y: CGFloat,
    width: CGFloat,
    height: CGFloat,
    tailDrop: CGFloat,
    radius: CGFloat
  ) -> UIBezierPath {
    let path = UIBezierPath()
    let maxX = x + width
    let maxY = y + height
    let tailTipX = x + 48
    let tailTipY = maxY + tailDrop
    let tailRightX = x + 228

    path.move(to: CGPoint(x: x + radius, y: y))
    path.addLine(to: CGPoint(x: maxX - radius, y: y))
    path.addQuadCurve(to: CGPoint(x: maxX, y: y + radius), controlPoint: CGPoint(x: maxX, y: y))
    path.addLine(to: CGPoint(x: maxX, y: maxY - radius))
    path.addQuadCurve(to: CGPoint(x: maxX - radius, y: maxY), controlPoint: CGPoint(x: maxX, y: maxY))
    path.addLine(to: CGPoint(x: tailRightX, y: maxY))
    path.addLine(to: CGPoint(x: tailTipX + 26, y: tailTipY - 12))
    path.addQuadCurve(
      to: CGPoint(x: x + 36, y: tailTipY - 38),
      controlPoint: CGPoint(x: x + 36, y: tailTipY + 12)
    )
    path.addLine(to: CGPoint(x: x + 36, y: maxY - 40))
    path.addQuadCurve(to: CGPoint(x: x, y: maxY - radius), controlPoint: CGPoint(x: x, y: maxY - 76))
    path.addLine(to: CGPoint(x: x, y: y + radius))
    path.addQuadCurve(to: CGPoint(x: x + radius, y: y), controlPoint: CGPoint(x: x, y: y))
    path.close()
    return path
  }

  private func updateItems() {
    tabBar.items = tabs.enumerated().compactMap { index, tab in
      guard let item = itemsByTab[tab] else { return nil }
      item.tag = index
      return item
    }
    updateBadges()
    updateSelection()
  }

  private func updateBadges() {
    for (tab, item) in itemsByTab {
      let text = tabBadgeTexts[tab]
      item.badgeValue = (text?.isEmpty == false) ? text : nil
      if let hex = tabBadgeColors[tab], let color = Self.parseHexColor(hex) {
        item.badgeColor = color
      } else {
        item.badgeColor = nil
      }
    }
  }

  private static func parseHexColor(_ hex: String) -> UIColor? {
    let trimmed = hex.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "#", with: "")
    guard trimmed.count == 6, let value = UInt64(trimmed, radix: 16) else { return nil }
    let r = CGFloat((value >> 16) & 0xFF) / 255.0
    let g = CGFloat((value >> 8) & 0xFF) / 255.0
    let b = CGFloat(value & 0xFF) / 255.0
    return UIColor(red: r, green: g, blue: b, alpha: 1.0)
  }

  private func layoutCompose(alongside frame: CGRect) {
    guard showsCompose, frame.height > 0 else { return }
    let row = convert(frame, from: tabBar)
    let size = row.height + 8
    composeButton.frame = CGRect(x: row.maxX + 16, y: row.midY - size / 2, width: size, height: size)
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    if showsCompose, let target = composeButton.hitTest(convert(point, to: composeButton), with: event) {
      return target
    }
    return tabBar.hitTest(convert(point, to: tabBar), with: event)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateSelection()
  }

  // Give symbols and bitmap assets the same image box; UIKit otherwise scales symbols independently.
  private func tabIcon(_ image: UIImage?) -> UIImage? {
    guard let image else { return nil }
    let canvas = CGSize(width: 28, height: 28)
    let scale = min(24 / image.size.width, 24 / image.size.height)
    let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
    return UIGraphicsImageRenderer(size: canvas).image { _ in
      image.draw(in: CGRect(x: (canvas.width - size.width) / 2, y: (canvas.height - size.height) / 2, width: size.width, height: size.height))
    }.withRenderingMode(.alwaysTemplate)
  }

  private func updateSelection() {
    guard let item = itemsByTab[selectedTab], tabBar.items?.contains(item) == true else { return }
    guard tabBar.selectedItem !== item else { return }
    tabBar.selectedItem = item
  }

  func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
    guard tabs.indices.contains(item.tag) else { return }
    onSelectionChange(["tab": tabs[item.tag]])
  }
}
