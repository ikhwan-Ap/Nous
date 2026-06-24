<script lang="ts">
  import type { Project } from '$lib/types';

  let {
    projects = [],
    current = '',
    onchange
  }: {
    projects?: Project[];
    current?: string;
    onchange?: (slug: string) => void;
  } = $props();

  function handleChange(e: Event) {
    const target = e.target as HTMLSelectElement;
    onchange?.(target.value);
  }
</script>

<label class="form-control w-full max-w-[10rem]">
  <select class="select select-bordered select-sm" value={current} onchange={handleChange}>
    {#each projects as p}
      <option value={p.slug}>{p.label || p.slug}</option>
    {/each}
  </select>
</label>
