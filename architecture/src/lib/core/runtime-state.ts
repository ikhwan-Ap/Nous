export type RuntimeMode = 'analysis_only_read_only' | 'analysis_with_policy';

export function isRuntimeEnabled(envValue?: string): boolean {
  const raw = (envValue ?? process.env.NOUS_RUNTIME_ENABLED ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

export function isAutonomousAllowed(envValue?: string): boolean {
  // Runtime availability and mutation authority remain separate, default-off controls.
  const raw = (envValue ?? process.env.NOUS_AUTONOMOUS_ENABLED ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

export function isWriteAccessAllowed(envValue?: string): boolean {
  // A8: write access to project code. Requires runtime + autonomous + this flag.
  // Default false. PM-gated. High-risk actions still blocked per policy matrix.
  const raw = (envValue ?? process.env.NOUS_WRITE_ACCESS_ENABLED ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

export function runtimeLabel(enabled = isRuntimeEnabled()): 'ENABLED' | 'NOT_ENABLED' {
  return enabled ? 'ENABLED' : 'NOT_ENABLED';
}

export function runtimeMode(enabled = isRuntimeEnabled()): RuntimeMode {
  return enabled ? 'analysis_with_policy' : 'analysis_only_read_only';
}

export function runtimeStateSummary(): {
  runtime: 'ENABLED' | 'NOT_ENABLED';
  mode: RuntimeMode;
  autonomousExecution: boolean;
  writeAccess: boolean;
} {
  const enabled = isRuntimeEnabled();
  const autonomous = enabled && isAutonomousAllowed();
  return {
    runtime: runtimeLabel(enabled),
    mode: runtimeMode(enabled),
    autonomousExecution: autonomous,
    // Availability flags never replace scoped authorization.
    writeAccess: autonomous && isWriteAccessAllowed(),
  };
}
