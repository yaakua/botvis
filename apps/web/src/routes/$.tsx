import {
  createFileRoute,
  notFound,
  useLocation,
  useRouter,
  type ErrorComponentProps,
} from "@tanstack/react-router";

import { SessionErrorBoundary, SessionErrorFallback } from "../components/SessionErrorBoundary";
import { SidebarInset } from "../components/ui/sidebar";
import { ProductRoutePage } from "../product/ProductSlots";
import { WEB_PRODUCT } from "../product/productEntry";
import { findExperimentalWebRoute } from "../product/WebProduct";

function ProductRouteView() {
  const pathname = useLocation({ select: (location) => location.pathname });
  return (
    <SessionErrorBoundary resetKeys={[pathname]}>
      <ProductRoutePage pathname={pathname} />
    </SessionErrorBoundary>
  );
}

function ProductRouteErrorView({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
      <SessionErrorFallback
        error={error}
        reportToTelemetry
        onRetry={() => {
          reset();
          void router.invalidate();
        }}
      />
    </SidebarInset>
  );
}

// Pages of the web product's features. A path no feature owns stays not found.
export const Route = createFileRoute("/$")({
  beforeLoad: ({ location }) => {
    if (findExperimentalWebRoute(WEB_PRODUCT, location.pathname) === undefined) throw notFound();
  },
  component: ProductRouteView,
  errorComponent: ProductRouteErrorView,
});
