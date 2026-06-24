<script lang="ts">
  let { label, value, color = 'var(--accent, #3b82f6)' }: {
    label: string;
    value: string | number;
    color?: string;
  } = $props();
</script>

<article class="stats shadow">
  <div class="stat">
    <div class="stat-value" style="color: {color}">{value}</div>
    <div class="stat-title">{label}</div>
  </div>
</article>