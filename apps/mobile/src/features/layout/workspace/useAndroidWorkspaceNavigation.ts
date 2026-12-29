import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import { use, useCallback } from "react";
import { BackHandler, Keyboard, Platform } from "react-native";
import { returnToAndroidWorkspaceList } from "../../../lib/android-workspace-navigation";
import { cancelOpeningEnvironmentThread } from "../../../state/threads";
import { PhoneSessionDrawerControl } from "../../botvis/phoneSessionDrawer.context";
import { firstWorkspaceDetailOpen } from "./workspace-selection-store";

export function useWorkspaceBackNavigation() {
  const navigation = useNavigation();
  return () => {
    if (Platform.OS === "android") returnToAndroidWorkspaceList(navigation);
    else if (navigation.canGoBack()) navigation.goBack();
    else navigation.dispatch(StackActions.replace("Home"));
  };
}

export function useAndroidWorkspaceBack() {
  const navigation = useNavigation();
  const goBack = useWorkspaceBackNavigation();
  const phoneDrawer = use(PhoneSessionDrawerControl);
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android") return;
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        if (Keyboard.isVisible()) Keyboard.dismiss();
        else if (phoneDrawer && (!navigation.canGoBack() || firstWorkspaceDetailOpen(navigation))) {
          if (phoneDrawer.isOpen()) phoneDrawer.handleBack();
          else phoneDrawer.open();
        } else {
          cancelOpeningEnvironmentThread();
          goBack();
        }
        return true;
      });
      return () => subscription.remove();
    }, [goBack, navigation, phoneDrawer]),
  );
  return goBack;
}
