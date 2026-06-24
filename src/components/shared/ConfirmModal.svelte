<script lang="ts">
  import type { Snippet } from 'svelte';

  let { open = $bindable(false), title = 'Confirm', message = '', onConfirm, onCancel, confirmLabel = 'Confirm', confirmClass = 'btn-warning' }: {
    open?: boolean;
    title?: string;
    message?: string;
    onConfirm?: () => void;
    onCancel?: () => void;
    confirmLabel?: string;
    confirmClass?: string;
  } = $props();

  function handleCancel() {
    open = false;
    onCancel?.();
  }

  function handleConfirm() {
    onConfirm?.();
  }
</script>

{#if open}
  <div class="modal modal-open">
    <div class="modal-box">
      <h3 class="font-bold text-lg">{title}</h3>
      <p class="py-4">{message}</p>
      <div class="modal-action">
        <button class="btn btn-sm" onclick={handleCancel}>Cancel</button>
        <button class="btn btn-sm {confirmClass}" onclick={handleConfirm}>
          {confirmLabel}
        </button>
      </div>
    </div>
  </div>
{/if}
