import { useEffect, useRef } from "react";
import App from "./App";
import { AuthGate } from "./components/AuthGate";
import { PendingPageWorkUnloadGuard } from "./components/app/PendingPageWorkUnloadGuard";
import { ConnectEmbeddedApp } from "./features/connect/ConnectEmbeddedApp";
import { isConnectFramePath } from "./features/connect/protocol";
import { notifyHostWorkspaceReady } from "./utils/hostReady";

export function WebRoot({
  pathname,
  onWorkbenchEntry,
}: {
  pathname: string;
  onWorkbenchEntry?: () => void;
}) {
  const isConnectFrame = isConnectFramePath(pathname);
  const initialized = useRef(false);
  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true;
      onWorkbenchEntry?.();
    }
    // 普通工作台/登录页交由 AuthGate 离开 checking 后再通知 iOS 宿主，避免鉴权期间提前揭开快照露出空屏。
    if (isConnectFrame) {
      notifyHostWorkspaceReady();
    }
  }, [isConnectFrame, onWorkbenchEntry]);
  return (
    <>
      <PendingPageWorkUnloadGuard />
      {isConnectFrame ? (
        <ConnectEmbeddedApp />
      ) : (
        <AuthGate>
          <App />
        </AuthGate>
      )}
    </>
  );
}
