import Animated, { ReduceMotion, useReducedMotion, ZoomIn } from "react-native-reanimated";

import { MOBILE_SPRING_PHYSICS } from "../../lib/designTokens";
import { SymbolView } from "./AppSymbol";

const CHECK_ENTERING = ZoomIn.springify()
  .stiffness(MOBILE_SPRING_PHYSICS.bouncy.stiffness)
  .damping(MOBILE_SPRING_PHYSICS.bouncy.damping)
  .mass(MOBILE_SPRING_PHYSICS.bouncy.mass)
  .reduceMotion(ReduceMotion.System);

/** The enclosing radio row owns selection, touch and accessibility. */
export function RadioIndicator({ selected }: { readonly selected: boolean }) {
  const reducedMotion = useReducedMotion();
  return selected ? (
    <Animated.View entering={reducedMotion ? undefined : CHECK_ENTERING}>
      <SymbolView name="checkmark" size={16} tintColorClassName="accent-icon" />
    </Animated.View>
  ) : null;
}
