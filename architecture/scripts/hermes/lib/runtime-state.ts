export type RuntimeMode = 'analysis_only_read_only' | 'analysis_with_policy';

export function isRuntimeEnabled(envValue?: string): boolean {
  const raw = (envValue ?? process.env.HERMES_RUNTIME_ENABLED ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

export function isAutonomousAllowed(envValue?: string): boolean {
  // P-003: even when runtime is enabled, autonomous execution stays off
  // unless explicitly + separately allowed. Default false.
  const raw = (envValue ?? process.env.HERMES_AUTONOMOUS_ENABLED ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

export function isWriteAccessAllowed(envValue?: string): boolean {
  // A8: write access to project code. Requires runtime + autonomous + this flag.
  // Default false. PM-gated. High-risk actions still blocked per policy matrix.
  const raw = (envValue ?? process.env.HERMES_WRITE_ACCESS_ENABLED ?? '').trim().toLowerCase();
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
  p003Open: boolean;
} {
  const enabled = isRuntimeEnabled();
  const p003Open = process.env.HERMES_P003_OPEN === 'true';
  // When P-003 is open, autonomous execution is allowed regardless of the autonomous flag
  const autonomous = enabled && (isAutonomousAllowed() || p003Open);
  return {
    runtime: runtimeLabel(enabled),
    mode: runtimeMode(enabled),
    autonomousExecution: autonomous,
    // write access requires runtime + autonomous + explicit write flag.
    // High-risk actions still blocked per policy matrix (P-001..P-013) + action_gate.
    writeAccess: autonomous && isWriteAccessAllowed(),
    p003Open,
  };
}
