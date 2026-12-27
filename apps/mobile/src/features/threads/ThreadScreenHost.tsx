import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { View } from "react-native";

import { ScreenContent } from "../../components/ui/ScreenContent";
import { ThreadDetailScreen, type ThreadDetailScreenProps } from "./ThreadDetailScreen";

type ThreadScreenBodyContent =
  | { readonly props: ThreadDetailScreenProps }
  | { readonly fallback: ReactNode };

function createThreadScreenStore() {
  let currentHeader: ReactNode = null;
  let currentBody: ThreadScreenBodyContent | null = null;
  const headerListeners = new Set<() => void>();
  const bodyListeners = new Set<() => void>();
  return {
    getHeaderSnapshot: () => currentHeader,
    subscribeHeader: (listener: () => void) => {
      headerListeners.add(listener);
      return () => {
        headerListeners.delete(listener);
      };
    },
    getBodySnapshot: () => currentBody,
    subscribeBody: (listener: () => void) => {
      bodyListeners.add(listener);
      return () => {
        bodyListeners.delete(listener);
      };
    },
    publish: (header: ReactNode, body: ThreadScreenBodyContent) => {
      const headerChanged = !Object.is(currentHeader, header);
      const bodyChanged = !Object.is(currentBody, body);
      currentHeader = header;
      currentBody = body;
      if (headerChanged) {
        for (const listener of headerListeners) listener();
      }
      if (bodyChanged) {
        for (const listener of bodyListeners) listener();
      }
    },
  };
}
const ThreadScreenContext = createContext<ReturnType<typeof createThreadScreenStore> | null>(null);

// Isolating the header outlet from body updates prevents feed/streaming commits from forcing
// Android's native Compose TopAppBar and header IconButtons to re-reconcile while loading.
function ThreadScreenHeaderOutlet() {
  const store = useContext(ThreadScreenContext)!;
  return useSyncExternalStore(store.subscribeHeader, store.getHeaderSnapshot);
}

function ThreadScreenBodyOutlet() {
  const store = useContext(ThreadScreenContext)!;
  const content = useSyncExternalStore(store.subscribeBody, store.getBodySnapshot);
  if (content === null) return null;
  const body = "props" in content ? <ThreadDetailScreen {...content.props} /> : content.fallback;
  return <ScreenContent surface="canvas">{body}</ScreenContent>;
}

// Controllers can change from draft to live without replacing the native screen,
// the keyboard host, or the editor. Publish before paint to avoid an intermediate frame.
export function ThreadScreenHost({ children }: { readonly children: ReactNode }) {
  const [store] = useState(createThreadScreenStore);
  return (
    <ThreadScreenContext.Provider value={store}>
      {children}
      <View className="flex-1 bg-screen android:bg-header">
        <ThreadScreenHeaderOutlet />
        <ThreadScreenBodyOutlet />
      </View>
    </ThreadScreenContext.Provider>
  );
}

export function ThreadScreenBinding(props: ThreadDetailScreenProps) {
  const store = useContext(ThreadScreenContext)!;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the route's thread screen props to the external store the outlet reads
  useLayoutEffect(() => {
    store.publish(props.header ?? null, { props });
  });
  return null;
}

export function ThreadScreenFallback({
  children,
  header,
}: {
  readonly children: ReactNode;
  readonly header?: ReactNode;
}) {
  const store = useContext(ThreadScreenContext)!;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the fallback content and header to the external store the outlet reads
  useLayoutEffect(() => {
    store.publish(header ?? null, { fallback: children });
  });
  return null;
}
