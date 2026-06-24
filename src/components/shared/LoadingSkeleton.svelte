<script lang="ts">
  let { lines = 2 }: { lines?: number } = $props();
</script>

{#each Array(lines) as _, i}
  <div class="skeleton h-12 w-full mb-4"></div>
{/each}
