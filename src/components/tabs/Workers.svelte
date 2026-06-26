<script lang="ts">
  import WorkersComposer from './WorkersComposer.svelte';
  import WorkersAccountGateway from './WorkersAccountGateway.svelte';

  type SubTab = 'composer' | 'account-gateway';
  let activeSubTab = $state<SubTab>('composer');

  const subTabs: Array<{ id: SubTab; label: string }> = [
    { id: 'composer', label: 'Composer Wiring' },
    { id: 'account-gateway', label: 'Account Gateway' },
  ];
</script>

<div class="space-y-5">
  <div class="tabs tabs-bordered">
    {#each subTabs as tab}
      <button
        class="tab tab-sm tab-lifted"
        class:tab-active={activeSubTab === tab.id}
        onclick={() => activeSubTab = tab.id}
      >
        {tab.label}
      </button>
    {/each}
  </div>

  {#if activeSubTab === 'composer'}
    <WorkersComposer />
  {:else if activeSubTab === 'account-gateway'}
    <WorkersAccountGateway />
  {/if}
</div>
