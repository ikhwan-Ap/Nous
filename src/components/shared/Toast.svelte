<script lang="ts">
  import { toastMessage } from '$lib/stores';

  let show = $state(false);

  $effect(() => {
    if ($toastMessage) {
      show = true;
      const id = setTimeout(() => {
        show = false;
        toastMessage.set('');
      }, 2600);
      return () => clearTimeout(id);
    }
  });
</script>

{#if show}
  <output class="toast toast-bottom toast-center z-[100]">
    <div class="alert alert-info shadow-lg">
      <span>{$toastMessage}</span>
    </div>
  </output>
{/if}