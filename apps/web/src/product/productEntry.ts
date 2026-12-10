import { BOTVIS_WEB_FEATURE } from "@botvis/web/feature";
import { COMPUTER_USE_WEB_FEATURE } from "@t3tools/computer-use-web/feature";
import { TASKS_WEB_FEATURE } from "@t3tools/tasks-web/feature";
import {
  UPCOMPUTER_PRODUCT_FLAGS,
  UPCOMPUTER_PRODUCT_SURFACES,
} from "@t3tools/shared/productFlags";

import { LINKED_PROJECTS_WEB_FEATURE } from "../linkedProjects/feature";
import { THREAD_PROJECT_MOVE_WEB_FEATURE } from "../threadProjectMove/feature";
import { USER_SURVEYS_WEB_FEATURE } from "../userSurvey/feature";
import { composeExperimentalWebFeatures } from "./WebProduct";

// Botvis replaces the sidebar Bots section, primary nav, and right-panel Tasks views
// with its Bot-first sidebar and Botvis control surfaces; keep Tasks routes, RPCs,
// and Instructions settings available.
const {
  sidebarSection: _tasksSidebarSection,
  navigation: _tasksNavigation,
  composerRecipients: _tasksComposerRecipients,
  subscribeComposerRecipients: _tasksSubscribeComposerRecipients,
  rightPanelSurfaces: _tasksRightPanelSurfaces,
  ...TASKS_WEB_FEATURE_FOR_BOTVIS
} = TASKS_WEB_FEATURE;

/**
 * The web product this build ships: core plus its web features, with the
 * upstream features UpComputer does not ship hidden and its own versions of
 * the replaceable surfaces. Another product build replaces this module with
 * its own composition.
 */
export const WEB_PRODUCT = composeExperimentalWebFeatures(
  [
    BOTVIS_WEB_FEATURE,
    COMPUTER_USE_WEB_FEATURE,
    LINKED_PROJECTS_WEB_FEATURE,
    THREAD_PROJECT_MOVE_WEB_FEATURE,
    TASKS_WEB_FEATURE_FOR_BOTVIS,
    USER_SURVEYS_WEB_FEATURE,
  ],
  { flags: UPCOMPUTER_PRODUCT_FLAGS, surfaces: UPCOMPUTER_PRODUCT_SURFACES },
);
