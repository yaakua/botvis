# UI Design Guidelines

Botvis is a high-frequency, local-first multi-agent workspace and Bot control plane. Every page across Web (`apps/web`, `packages/botvis-web`, `packages/tasks-web`), Desktop (`apps/desktop-wails`), and Mobile (`apps/mobile`) follows this unified design standard. New pages and visual changes must satisfy all 25 rules and pass the multi-screen visual check before delivery.

## 1. Radius and Shape

1. **Scale border radius to component size.** Do not apply one radius everywhere:
   - Micro badges, status tags, and inline chips: `rounded-md` (6px).
   - Buttons, inputs, list rows, and compact icon buttons: `rounded-lg` (8px) or `rounded-xl` (12px for 44-48px touch targets).
   - Cards, panels, and grouped sections: `rounded-xl` (12px) or `rounded-2xl` (16px) for outer shells/modals.
2. **Match inner radius to outer radius and padding.** Keep concentric geometry (`innerRadius ≈ max(4px, outerRadius - padding)`). Example: a `rounded-2xl` (16px) container with `p-2` (8px) holds `rounded-lg` (8px) children; with `p-3` (12px) or `p-4` (16px) it holds `rounded-lg` (8px) or `rounded-md` (6px) children.
3. **Avoid pill-shaping every button and tag.** Reserve `rounded-full` for avatars, circular icon toggles (such as send/close buttons), and status dots. Action buttons, filter tabs, and metadata tags use `rounded-md` or `rounded-lg`, not capsules.
4. **Keep radius consistent within the same component family.** All peer buttons, peer filter chips, peer inputs, and peer cards within a view share the same radius step.

## 2. Spacing and Whitespace

5. **Prefer the 4px spacing scale: `4, 8, 12, 16, 24, 32, 48`** (`gap-1`, `gap-2`, `gap-3`, `gap-4`, `gap-6`, `gap-8`, `gap-12` and matching `p-*`/`m-*`). Avoid arbitrary off-grid gaps (such as `10px`, `14px`, `18px`, `22px`) unless required by an existing system metric (e.g. safe areas or titlebar height).
6. **Keep intra-group spacing strictly smaller than inter-group spacing.** Inside a group (title + subtitle, label + control, rows inside one list), use `4px` to `8px` (`gap-1` / `gap-2`). Between peer items use `8px` to `12px` (`gap-2` / `gap-3`). Between distinct sections use `24px` to `32px` (`gap-6` / `gap-8`).
7. **Never let text sit flush against a card or container edge.** Compact rows need at least `px-3 py-2` (12px/8px); standard cards and panels need `p-4` (16px) or `px-4 py-3` (16px/12px); modals and drawers need `p-4` to `p-6` (16px-24px).
8. **Avoid meaningless empty whitespace.** Keep hero headers compact, collapse empty decorative zones, and ensure above-the-fold viewports (including 390×844 mobile) expose real actions and content without forcing unnecessary scrolling.

## 3. Alignment and Layout

9. **Align headings, body text, icons, and buttons strictly on shared baselines and axes.** Left edges of section headings, list titles, and descriptions must line up cleanly; action controls align vertically centered with their row or top-aligned with multi-line blocks deliberately.
10. **Standardize icon size, stroke weight, and icon-to-text gap.**
    - Inline/compact controls: `14px` to `16px` (`size-3.5` / `size-4`), `strokeWidth={1.75}` (Lucide default/consistent).
    - Primary list/nav/header actions: `16px` to `18px` (`size-4` / `size-[18px]`).
    - Icon-to-label gap: `8px` (`gap-2`) for standard controls, `4px` (`gap-1`) or `6px` (`gap-1.5`) for compact inline badges.
    - Mobile header icon buttons must keep a `44px` to `48px` (`size-11` / `size-12`) touch target.
11. **Use indentation to distinguish menu and navigation hierarchy.** Sub-items under a group or section indent cleanly relative to parent headers rather than adding extra nested boxes.
12. **Do not turn all content into equal-sized cards.** Match layout geometry to content role: use a highlighted banner or feature row for the primary call to action, compact horizontal strips for quick shortcuts, flat divided lists for secondary options or records, and structured tables/grids only for comparable peer entities (such as Store apps or Data Hub rows).

## 4. Typography and Information Hierarchy

13. **Give every region a single clear visual focus.** Each view and section has one primary heading or action, supported by clearly subordinated secondary controls and metadata.
14. **Avoid bolding everything.** Reserve `font-semibold` / `font-bold` for page titles, section headers, and primary item names. Body copy, descriptions, button labels (except primary CTAs when needed), and metadata stay `font-normal` or `font-medium`.
15. **De-emphasize secondary text while keeping it clearly legible.** Use `text-muted-foreground` (or `text-foreground/70` on tinted surfaces) at readable sizes (`12px` to `13px`, avoiding microscopic or ultra-low-opacity copy such as `opacity-40` on body descriptions).
16. **Highlight key numbers and unify numeric alignment.** Apply `tabular-nums` (`font-variant-numeric: tabular-nums`) to counts, quotas, latency, prices, timestamps, and KPI figures; right-align numeric columns in tables and summary lists.

## 5. Color and Decoration

17. **Never use default blue-purple gradients or glow effects.** Botvis uses neutral paper/ink surfaces with the warm coral/terracotta brand accent (`--primary`), semantic status colors only where meaningful, and zero AI-template neon glows or purple-blue gradients.
18. **Do not wrap every icon in a colored background box.** Default to bare linear icons (`text-muted-foreground` or `text-primary` on the highlighted item). Use tinted icon containers only for genuine brand/app avatars or a single focal status badge.
19. **Minimize card-in-card nesting and duplicate borders.** Prefer flat surfaces, subtle background tint shifts (`bg-muted/35`, `bg-card`), or single hairlines (`divide-y divide-border/60`) instead of bordered cards stacked inside bordered cards.
20. **Keep shadows light and natural.** Prefer crisp 1px borders (`border-border/70`) over heavy drop shadows; reserve subtle elevation (`shadow-xs` / `shadow-sm`) for popovers, menus, and floating modals.
21. **Never rely on color alone to convey status.** Pair status tints with explicit text labels, icons, or shape cues (e.g. "Running" / "Pending" / "Connected" + distinct icon) so states remain unmistakable for all users.

## 6. Product Identity

22. **Avoid generic landing-page templates.** Design every screen as a focused developer and operator workspace, not a marketing hero with uniform feature boxes.
23. **Let the product workflow dictate visual style.** High-frequency views (Chat, Sessions, Tasks, Schedules, Connectors, Data Hub, Settings) prioritize scan speed, direct actionability, and calm density.
24. **Use real content; never fabricate data or fake capabilities.** Empty states guide users to real actions (sign in, configure a model, import a project, browse real store items) without placeholder telemetry or mocked stats.
25. **Maintain consistent branding, typography, and interaction patterns across Web, Desktop, and Mobile.** Preserve the Botvis mascot/mark without decorative rings, use shared design tokens and `packages/client-runtime` logic, and keep PC and Mobile visually and functionally aligned.

## Mandatory Multi-Screen Verification Gate

Checking code alone is never sufficient for UI work. Before declaring any page or visual change done:

1. **Open the real rendered app** in a browser (via Botvis `preview_*` tools or isolated local dev server) and inspect actual screenshots across all three viewports:
   - **Desktop**: `1440×900`
   - **Tablet**: `820×1180`
   - **Mobile Web**: `390×844` (plus narrow edge check at `375px` / `320px` when touching dense bars or grids)
   - When `apps/mobile` is changed, also inspect live **Android / iOS** screenshots (including dark mode).
2. **Audit every screenshot item-by-item against these 9 dimensions:**
   - Radius and shape consistency
   - Spacing and whitespace rhythm
   - Alignment and baseline precision
   - Visual focus and typography hierarchy
   - Restraint in decoration, borders, and shadows
   - Information density and scanability
   - Color restraint and non-color status cues
   - Multi-screen responsiveness (no clipping, overlap, horizontal scroll, or tiny touch targets)
   - Product identity and PC/Mobile consistency
3. **Fix any defects found and re-capture screenshots** until all checks pass cleanly. Include before/after screenshots when delivering visual changes.
