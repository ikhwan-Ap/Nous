<script lang="ts">
  let { label, value, loading = false }: {
    label: string;
    value: string | number;
    loading?: boolean;
  } = $props();
</script>

<div class="stat p-2">
  <div class="stat-title text-xs">{label}</div>
  <div class="stat-value text-xl">
    {#if loading}
      <div class="skeleton h-7 w-16"></div>
    {:else}
      {value}
    {/if}
  </div>
</div>
