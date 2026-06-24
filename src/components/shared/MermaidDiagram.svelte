<script lang="ts">
  import { onMount } from 'svelte';
  import mermaid from 'mermaid';

  interface Props {
    chart: string;
    class?: string;
    title?: string;
  }

  let { chart, class: className = '', title = 'Diagram' }: Props = $props();
  let mounted = $state(false);
  let svg = $state('');
  let error = $state('');
  let seq = 0;

  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'default';
  }

  async function renderDiagram() {
    if (!mounted || !chart.trim()) return;
    const renderSeq = ++seq;
    error = '';

    try {
      mermaid.initialize({
        startOnLoad: false,
        theme: currentTheme(),
        securityLevel: 'strict',
        flowchart: {
          useMaxWidth: true,
          htmlLabels: false,
          curve: 'basis'
        }
      });

      const result = await mermaid.render(`hermes-mermaid-${Date.now()}-${renderSeq}`, chart);
      if (renderSeq === seq) svg = result.svg;
    } catch (err: any) {
      if (renderSeq !== seq) return;
      svg = '';
      error = err?.message || String(err);
    }
  }

  onMount(() => {
    mounted = true;
    renderDiagram();

    const observer = new MutationObserver(renderDiagram);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    return () => {
      mounted = false;
      observer.disconnect();
    };
  });

  $effect(() => {
    chart;
    if (mounted) renderDiagram();
  });
</script>

<div class={`rounded-lg bg-base-200/60 p-3 overflow-auto ${className}`} aria-label={title}>
  {#if error}
    <div class="alert alert-error mb-3 text-sm">
      <span>Mermaid render failed: {error}</span>
    </div>
    <pre class="text-xs bg-base-300 p-3 rounded overflow-auto whitespace-pre-wrap">{chart}</pre>
  {:else if svg}
    <div class="mermaid-svg min-w-[900px] [&_svg]:mx-auto [&_svg]:max-w-none [&_svg]:h-auto">
      {@html svg}
    </div>
  {:else}
    <div class="skeleton h-96 w-full"></div>
  {/if}
</div>
