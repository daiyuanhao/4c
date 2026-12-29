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
  const initialized = useRef(false);
  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true;
      onWorkbenchEntry?.();
    }
    // 无论是工作台、登录/鉴权页还是 Connect 嵌入页，首次绘制后均通知 iOS 宿主撤去启动快照。
    notifyHostWorkspaceReady();
  }, [onWorkbenchEntry]);
  return (
    <>
      <PendingPageWorkUnloadGuard />
      {isConnectFramePath(pathname) ? (
        <ConnectEmbeddedApp />
      ) : (
        <AuthGate>
          <App />
        </AuthGate>
      )}
    </>
  );
}
