/**
 * Pure selector separating desktop ACP workbench mode (`acp_desk`) from the
 * web preview surface (`host_control_preview`) on the Work stage.
 *
 * Keeps Work stage routing deterministic without importing Tauri IPC bindings,
 * host routes, or UI components.
 */

export type WorkPrimarySurface = 'acp_desk' | 'host_control_preview';

export interface WorkSurfaceModeInput {
  isTauri: boolean;
  canvas: string;
  showDiagnostics?: boolean;
}

export interface WorkSurfaceMode {
  readonly primarySurface: WorkPrimarySurface;
  readonly mountDiagnosticsPane: boolean;
  readonly hideLegacyComposer: boolean;
}

export function resolveWorkSurfaceMode(input: WorkSurfaceModeInput): WorkSurfaceMode {
  const isTauri = input.isTauri === true;
  const normalizedCanvas = typeof input.canvas === 'string' ? input.canvas.trim().toLowerCase() : '';
  const isBrowserCanvas = normalizedCanvas === 'browser';

  return Object.freeze({
    primarySurface: isTauri ? 'acp_desk' : 'host_control_preview',
    mountDiagnosticsPane: isTauri && !isBrowserCanvas && input.showDiagnostics === true,
    hideLegacyComposer: isTauri || isBrowserCanvas,
  });
}
