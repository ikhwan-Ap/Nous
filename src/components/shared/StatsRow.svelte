<script lang="ts">
  import StatsItem from './StatsItem.svelte';

  let { items }: {
    items: { label: string; value: string | number; color?: string; loading?: boolean }[];
  } = $props();
</script>

<div class="card bg-base-100 shadow">
  <div class="card-body p-4">
    <div class="stats stats-vertical sm:stats-horizontal w-full bg-transparent shadow-none">
      {#each items as item}
        <StatsItem label={item.label} value={item.value} loading={item.loading} />
      {/each}
    </div>
  </div>
</div>
