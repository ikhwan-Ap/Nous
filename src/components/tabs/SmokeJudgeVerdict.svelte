<script lang="ts">
  let { judge, judgeVerdict, judgeColor }: {
    judge: { exists: boolean; data?: any; path?: string } | undefined;
    judgeVerdict: string | null;
    judgeColor: string;
  } = $props();
</script>

<div class="card bg-base-100 shadow">
  <div class="card-body">
    <h2 class="card-title text-sm">Judge Verdict</h2>
    {#if judge?.exists}
      <div class="space-y-2">
        {#if judgeVerdict}
          {@const confidence = judge.data?.confidence}
          {@const summary = judge.data?.summary || judge.data?.reason || ''}
          <div class="flex items-center gap-2">
            <span class="badge badge-sm {judgeColor}">{judgeVerdict}</span>
            {#if confidence != null}
              <span class="text-sm text-base-content/60">confidence {confidence}</span>
            {/if}
          </div>
          {#if summary}
            <p class="text-sm text-base-content/70">{String(summary).slice(0, 600)}</p>
          {/if}
        {:else}
          <pre class="text-xs bg-base-200 p-3 rounded overflow-auto">{JSON.stringify(judge.data, null, 2)}</pre>
        {/if}
        {#if judge.path}
          <p class="text-xs text-base-content/60 font-mono">Source: {judge.path}</p>
        {/if}
      </div>
    {:else}
      <p class="text-sm text-base-content/60">No composer judge artifact found yet.</p>
    {/if}
  </div>
</div>