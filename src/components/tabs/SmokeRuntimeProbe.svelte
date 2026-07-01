<script lang="ts">
  import type { SmokeRoute } from '$lib/types';

  let { routeEntries, runtimeProbe }: {
    routeEntries: [string, SmokeRoute][];
    runtimeProbe: { path?: string } | undefined;
  } = $props();
</script>

<div class="card bg-base-100 shadow">
  <div class="card-body">
    <h2 class="card-title text-sm">Runtime Probe Routes</h2>
    <div class="overflow-x-auto">
      <table class="table table-sm w-full">
        <thead><tr><th>Route</th><th>API Calls</th><th>Errors</th><th>Page Errors</th><th>Ready</th></tr></thead>
        <tbody>
          {#each routeEntries as [name, route]}
            <tr>
              <td class="font-mono text-xs">{name}</td>
              <td>{route.apiCallCount ?? 0}</td>
              <td><span class="badge badge-sm {(route.apiErrors && route.apiErrors.length > 0) ? 'badge-error' : 'badge-ghost'}">{route.apiErrors?.length ?? 0}</span></td>
              <td><span class="badge badge-sm {(route.pageErrors && route.pageErrors.length > 0) ? 'badge-error' : 'badge-ghost'}">{route.pageErrors?.length ?? 0}</span></td>
              <td>
                <span class="badge badge-sm {route.routeContentReady && (!route.apiErrors || route.apiErrors.length === 0) && (!route.pageErrors || route.pageErrors.length === 0) && !route.pickerStuck ? 'badge-success' : route.pickerStuck ? 'badge-warning' : 'badge-error'}">
                  {route.routeContentReady && (!route.apiErrors || route.apiErrors.length === 0) && (!route.pageErrors || route.pageErrors.length === 0) && !route.pickerStuck ? 'PASS' : route.pickerStuck ? 'STUCK' : 'FAIL'}
                </span>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if runtimeProbe}
      <p class="text-xs text-base-content/50 mt-2 font-mono">Source: {runtimeProbe.path}</p>
    {/if}
  </div>
</div>