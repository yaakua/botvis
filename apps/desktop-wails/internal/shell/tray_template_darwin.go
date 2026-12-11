//go:build darwin

package shell

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa

#import <Cocoa/Cocoa.h>

static void botvisApplyTemplateToSubviews(NSView *view, BOOL isTemplate) {
	if (view == nil) {
		return;
	}
	if ([view isKindOfClass:[NSStatusBarButton class]]) {
		NSStatusBarButton *btn = (NSStatusBarButton *)view;
		if (btn.image != nil) {
			[btn.image setTemplate:isTemplate];
			[btn setNeedsDisplay:YES];
		}
		return;
	}
	for (NSView *sub in view.subviews) {
		botvisApplyTemplateToSubviews(sub, isTemplate);
	}
}

static void botvisSetStatusBarIconTemplate(bool isTemplate) {
	if (NSApp == nil) {
		return;
	}
	BOOL flag = isTemplate ? YES : NO;
	dispatch_async(dispatch_get_main_queue(), ^{
		if (NSApp == nil) {
			return;
		}
		for (NSWindow *win in [NSApp windows]) {
			botvisApplyTemplateToSubviews(win.contentView, flag);
		}
	});
}
*/
import "C"

func applyMacOSTrayIconTemplate(isTemplate bool) {
	C.botvisSetStatusBarIconTemplate(C.bool(isTemplate))
}
