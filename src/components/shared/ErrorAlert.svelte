<script lang="ts">
  let { message }: { message: string } = $props();
</script>

<div class="alert alert-error">
  <span>Error: {message}</span>
</div>
