<script lang="ts">
  let { page, totalPages, onchange }: {
    page: number;
    totalPages: number;
    onchange: (p: number) => void;
  } = $props();
</script>

<div class="flex justify-between items-center">
  <button class="btn btn-sm" disabled={page === 1} onclick={() => onchange(page - 1)}>Prev</button>
  <span class="text-sm">Page {page} / {totalPages}</span>
  <button class="btn btn-sm" disabled={page >= totalPages} onclick={() => onchange(page + 1)}>Next</button>
</div>
