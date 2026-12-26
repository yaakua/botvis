//go:build darwin

#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <QuartzCore/QuartzCore.h>
#include "darwin_ui.h"

static NSString *botvisNSString(const char *s) {
    if (!s) return @"";
    NSString *res = [NSString stringWithUTF8String:s];
    return res ? res : @"";
}

int botvis_darwin_is_zh(void) {
    @autoreleasepool {
        NSArray<NSString *> *langs = [NSLocale preferredLanguages];
        if (langs.count > 0) {
            NSString *first = [langs[0] lowercaseString];
            if ([first hasPrefix:@"zh"]) {
                return 1;
            }
        }
        return 0;
    }
}

double botvis_darwin_backing_scale(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSScreen *screen = [NSScreen mainScreen];
        CGFloat s = screen ? screen.backingScaleFactor : 2.0;
        if (s < 1.0) s = 1.0;
        if (s > 3.0) s = 3.0;
        return (double)s;
    }
}

@interface BotvisProgressView : NSView
@property (nonatomic, assign) BotvisDarwinLayout cardLayout;
@property (nonatomic, copy) NSString *versionPill;
@property (nonatomic, copy) NSString *headline;
@property (nonatomic, copy) NSString *subtitle;
@property (nonatomic, copy) NSString *stageText;
@property (nonatomic, copy) NSString *pctText;
@property (nonatomic, assign) uint8_t *pixels;
@property (nonatomic, assign) int pixelW;
@property (nonatomic, assign) int pixelH;
@end

@implementation BotvisProgressView

- (BOOL)isFlipped {
    return YES;
}

- (BOOL)isOpaque {
    return NO;
}

- (void)drawText:(NSString *)text
            font:(NSFont *)font
           color:(NSColor *)color
            rect:(NSRect)r
       alignment:(NSTextAlignment)align {
    if (text.length == 0) return;
    NSMutableParagraphStyle *ps = [[NSMutableParagraphStyle alloc] init];
    ps.alignment = align;
    ps.lineBreakMode = NSLineBreakByTruncatingTail;
    NSDictionary *attrs = @{
        NSFontAttributeName: font,
        NSForegroundColorAttributeName: color,
        NSParagraphStyleAttributeName: ps,
    };
    NSSize textSize = [text sizeWithAttributes:attrs];
    CGFloat dy = floor((r.size.height - textSize.height) * 0.5);
    if (dy < 0) dy = 0;
    NSRect drawRect = NSMakeRect(r.origin.x, r.origin.y + dy, r.size.width, textSize.height + 2.0);
    [text drawWithRect:drawRect options:NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingTruncatesLastVisibleLine attributes:attrs];
}

- (void)drawRect:(NSRect)dirtyRect {
    (void)dirtyRect;
    if (!self.pixels || self.pixelW <= 0 || self.pixelH <= 0) {
        return;
    }

    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    size_t bytesPerRow = (size_t)self.pixelW * 4;
    size_t totalBytes = bytesPerRow * (size_t)self.pixelH;
    CGDataProviderRef provider = CGDataProviderCreateWithData(NULL, self.pixels, totalBytes, NULL);
    CGImageRef cgImg = CGImageCreate(
        (size_t)self.pixelW,
        (size_t)self.pixelH,
        8,
        32,
        bytesPerRow,
        cs,
        kCGBitmapByteOrder32Little | kCGImageAlphaNoneSkipFirst,
        provider,
        NULL,
        false,
        kCGRenderingIntentDefault
    );

    CGContextRef ctx = [NSGraphicsContext currentContext].CGContext;
    if (cgImg && ctx) {
        CGContextSaveGState(ctx);
        // View is flipped (Y=0 at top); flip Y locally so the top-down BGRA image draws upright.
        CGContextTranslateCTM(ctx, 0.0, self.bounds.size.height);
        CGContextScaleCTM(ctx, 1.0, -1.0);
        CGContextDrawImage(ctx, self.bounds, cgImg);
        CGContextRestoreGState(ctx);
    }
    if (cgImg) CGImageRelease(cgImg);
    if (provider) CGDataProviderRelease(provider);
    if (cs) CGColorSpaceRelease(cs);

    BotvisDarwinLayout l = self.cardLayout;
    NSFont *fontPill = [NSFont systemFontOfSize:11.0 weight:NSFontWeightSemibold];
    NSFont *fontTitle = [NSFont systemFontOfSize:18.5 weight:NSFontWeightSemibold];
    NSFont *fontSub = [NSFont systemFontOfSize:12.5 weight:NSFontWeightRegular];
    NSFont *fontStage = [NSFont systemFontOfSize:12.0 weight:NSFontWeightRegular];
    NSFont *fontPct = [NSFont monospacedDigitSystemFontOfSize:12.5 weight:NSFontWeightSemibold];

    NSColor *colPill = [NSColor colorWithSRGBRed:168.0/255.0 green:168.0/255.0 blue:178.0/255.0 alpha:1.0];
    NSColor *colTitle = [NSColor colorWithSRGBRed:244.0/255.0 green:244.0/255.0 blue:245.0/255.0 alpha:1.0];
    NSColor *colSub = [NSColor colorWithSRGBRed:152.0/255.0 green:152.0/255.0 blue:162.0/255.0 alpha:1.0];
    NSColor *colStage = [NSColor colorWithSRGBRed:196.0/255.0 green:196.0/255.0 blue:206.0/255.0 alpha:1.0];
    NSColor *colPct = [NSColor colorWithSRGBRed:255.0/255.0 green:108.0/255.0 blue:64.0/255.0 alpha:1.0];

    [self drawText:self.versionPill font:fontPill color:colPill
              rect:NSMakeRect(l.pill_x, l.pill_y, l.pill_w, l.pill_h)
         alignment:NSTextAlignmentCenter];

    [self drawText:self.headline font:fontTitle color:colTitle
              rect:NSMakeRect(l.bar_x, l.title_top, l.bar_w, l.title_h)
         alignment:NSTextAlignmentCenter];

    [self drawText:self.subtitle font:fontSub color:colSub
              rect:NSMakeRect(l.bar_x - 16, l.sub_top, l.bar_w + 32, l.sub_h)
         alignment:NSTextAlignmentCenter];

    [self drawText:self.stageText font:fontStage color:colStage
              rect:NSMakeRect(l.bar_x, l.stage_y, l.bar_w - 56, l.stage_h)
         alignment:NSTextAlignmentLeft];

    [self drawText:self.pctText font:fontPct color:colPct
              rect:NSMakeRect(l.bar_x + l.bar_w - 64, l.stage_y, 64, l.stage_h)
         alignment:NSTextAlignmentRight];
}

@end

@interface BotvisProgressController : NSObject
@property (nonatomic, strong) NSWindow *window;
@property (nonatomic, strong) BotvisProgressView *view;
@property (nonatomic, strong) NSTimer *timer;
@property (nonatomic, assign) BOOL closing;
- (void)onTick:(NSTimer *)timer;
@end

@implementation BotvisProgressController

- (void)onTick:(NSTimer *)timer {
    (void)timer;
    if (self.closing) return;

    uint8_t *bgra = NULL;
    int pw = 0;
    int ph = 0;
    char stageBuf[256];
    char pctBuf[32];
    stageBuf[0] = '\0';
    pctBuf[0] = '\0';

    int shouldClose = botvisDarwinTick(&bgra, &pw, &ph, stageBuf, sizeof(stageBuf), pctBuf, sizeof(pctBuf));
    self.view.pixels = bgra;
    self.view.pixelW = pw;
    self.view.pixelH = ph;
    self.view.stageText = botvisNSString(stageBuf);
    self.view.pctText = botvisNSString(pctBuf);
    [self.view setNeedsDisplay:YES];

    if (shouldClose != 0) {
        self.closing = YES;
        [self.timer invalidate];
        self.timer = nil;
        [NSAnimationContext runAnimationGroup:^(NSAnimationContext *ctx) {
            ctx.duration = 0.18;
            self.window.animator.alphaValue = 0.0;
        } completionHandler:^{
            [NSApp terminate:nil];
        }];
    }
}

@end

void botvis_darwin_run(const BotvisDarwinLayout *layout,
                       const char *window_title,
                       const char *version_pill,
                       const char *headline,
                       const char *subtitle) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        // Accessory policy floats cleanly over the desktop without creating a duplicate Dock icon.
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];

        NSScreen *screen = [NSScreen mainScreen];
        NSRect vis = screen ? screen.visibleFrame : NSMakeRect(0, 0, 1440, 900);
        CGFloat x = vis.origin.x + floor((vis.size.width - layout->logical_w) * 0.5);
        CGFloat y = vis.origin.y + floor((vis.size.height - layout->logical_h) * 0.5);

        NSRect frame = NSMakeRect(x, y, layout->logical_w, layout->logical_h);
        NSWindow *win = [[NSWindow alloc] initWithContentRect:frame
                                                    styleMask:NSWindowStyleMaskBorderless
                                                      backing:NSBackingStoreBuffered
                                                        defer:NO];
        win.title = botvisNSString(window_title);
        win.opaque = NO;
        win.backgroundColor = [NSColor clearColor];
        win.hasShadow = YES;
        win.level = NSFloatingWindowLevel;
        win.movableByWindowBackground = YES;
        win.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;

        BotvisProgressView *view = [[BotvisProgressView alloc] initWithFrame:NSMakeRect(0, 0, layout->logical_w, layout->logical_h)];
        view.cardLayout = *layout;
        view.versionPill = botvisNSString(version_pill);
        view.headline = botvisNSString(headline);
        view.subtitle = botvisNSString(subtitle);
        view.wantsLayer = YES;
        view.layer.cornerRadius = 14.0;
        view.layer.masksToBounds = YES;
        win.contentView = view;

        BotvisProgressController *ctrl = [[BotvisProgressController alloc] init];
        ctrl.window = win;
        ctrl.view = view;
        [ctrl onTick:nil];

        win.alphaValue = 0.0;
        [win makeKeyAndOrderFront:nil];
        [app activateIgnoringOtherApps:YES];
        [NSAnimationContext runAnimationGroup:^(NSAnimationContext *ctx) {
            ctx.duration = 0.16;
            win.animator.alphaValue = 1.0;
        } completionHandler:nil];

        ctrl.timer = [NSTimer scheduledTimerWithTimeInterval:(1.0 / 30.0)
                                                      target:ctrl
                                                    selector:@selector(onTick:)
                                                    userInfo:nil
                                                     repeats:YES];
        [[NSRunLoop currentRunLoop] addTimer:ctrl.timer forMode:NSRunLoopCommonModes];

        [app run];
    }
}
