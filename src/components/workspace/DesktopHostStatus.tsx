import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { connectHostBridge } from '@/lib/host-bridge';

// IPC reachability is not admission, CLI readiness, or a capability claim.
export function DesktopHostStatus() {
  const desktop = isTauri();
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void connectHostBridge().then((bridge) => {
      if (active) setConnected(bridge !== null);
    });
    return () => { active = false; };
  }, [desktop]);
  if (!desktop) return null;
  return (
    <span role="status" aria-label="Desktop host connection"
      className="min-w-0 truncate text-[11px] text-muted-foreground"
      title="The local desktop IPC is separate from canonical execution admission. Launch controls remain unavailable until admission is bound.">
      {connected ? 'Desktop connected · launch unavailable' : 'Desktop host unavailable'}
    </span>
  );
}
