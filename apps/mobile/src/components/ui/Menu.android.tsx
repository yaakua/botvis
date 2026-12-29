import * as Haptics from "expo-haptics";
import { cloneElement, isValidElement, use, useRef, type ReactElement } from "react";
import type { GestureResponderEvent, PressableProps } from "react-native";
import { PhoneSessionDrawerMounted } from "../../features/botvis/phoneSessionDrawer.context";
import { shouldSuppressLongPressAfterDrag } from "../../features/botvis/phoneSessionDrawer.logic";
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";
import type { MenuProps } from "./Menu.types";

type LongPressChildProps = Pick<
  PressableProps,
  "onLongPress" | "onTouchStart" | "onTouchMove" | "onTouchEnd" | "onTouchCancel"
>;

export function Menu(props: MenuProps) {
  const phoneDrawerMounted = use(PhoneSessionDrawerMounted);
  const touchState = useRef({ startX: 0, startY: 0, dragged: false });

  if (props.shouldOpenOnLongPress && isValidElement(props.children)) {
    const child = props.children as ReactElement<LongPressChildProps>;
    return (
      <AndroidAnchoredMenu
        actions={props.actions}
        className={props.className}
        title={props.title}
        style={props.style}
        onPressAction={props.onPressAction}
      >
        {(open) =>
          cloneElement(child, {
            onTouchStart: (event: GestureResponderEvent) => {
              touchState.current.startX = event.nativeEvent.pageX;
              touchState.current.startY = event.nativeEvent.pageY;
              touchState.current.dragged = false;
              child.props.onTouchStart?.(event);
            },
            onTouchMove: (event: GestureResponderEvent) => {
              if (!touchState.current.dragged) {
                const dx = event.nativeEvent.pageX - touchState.current.startX;
                const dy = event.nativeEvent.pageY - touchState.current.startY;
                if (shouldSuppressLongPressAfterDrag(dx, dy)) {
                  touchState.current.dragged = true;
                }
              }
              child.props.onTouchMove?.(event);
            },
            onTouchEnd: (event: GestureResponderEvent) => {
              touchState.current.dragged = false;
              child.props.onTouchEnd?.(event);
            },
            onTouchCancel: (event: GestureResponderEvent) => {
              touchState.current.dragged = false;
              child.props.onTouchCancel?.(event);
            },
            onLongPress: () => {
              if (phoneDrawerMounted || touchState.current.dragged) {
                return;
              }
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              open();
            },
          })
        }
      </AndroidAnchoredMenu>
    );
  }
  return (
    <AndroidAnchoredMenu
      accessibilityLabel={props.accessibilityLabel}
      actions={props.actions}
      className={props.className}
      title={props.title}
      style={props.style}
      onPressAction={props.onPressAction}
    >
      {props.children}
    </AndroidAnchoredMenu>
  );
}
