<script lang="ts">
  let { status = 'ok', label = '' }: { status?: 'ok' | 'error' | 'warn' | 'timeout' | string; label?: string } = $props();

  const badgeClass = $derived({
    ok: 'badge-success',
    error: 'badge-error',
    warn: 'badge-warning',
    timeout: 'badge-warning'
  }[status] || 'badge-ghost');
</script>

<span class="badge {badgeClass}">{label || status}</span>