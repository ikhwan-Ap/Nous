<script lang="ts">
  import type { Snippet } from 'svelte';

  let { title, children }: {
    title?: string;
    children: Snippet;
  } = $props();
</script>

<div class="card bg-base-100 shadow">
  <div class="card-body">
    {#if title}
      <h2 class="card-title">{title}</h2>
    {/if}
    {@render children()}
  </div>
</div>
