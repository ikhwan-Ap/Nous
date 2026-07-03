<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { fetchWithAuth } from '$lib/api';
  import type { Project, ProjectListResponse } from '$lib/types';
  import { formatClock } from '$lib/utils/format';

  interface ChatMessage {
    role: 'user' | 'assistant';
    content: string;
    timestamp: number;
  }

  let projects = $state<Project[]>([]);
  let projectSlug = $state('');
  let backend = $state<'n8n' | 'hermes-v2'>('hermes-v2');
  let messages = $state<ChatMessage[]>([]);
  let input = $state('');
  let sending = $state(false);
  let sessionId = $state<string | null>(null);
  let error = $state('');
  let messagesContainer: HTMLDivElement | undefined = $state(undefined);
  let userScrolledUp = $state(false);

  const n8nWebhookUrl = 'http://localhost:5678/webhook/hermes-chat';

  onMount(async () => {
    try {
      const res = await fetchWithAuth<ProjectListResponse>('/api/project');
      projects = res.known || [];
      if (!projects.length && res.activeProject) {
        projects = [{ slug: res.activeProject, label: res.activeProject }];
      }
      if (projects.length > 0) {
        projectSlug = projects[0].slug;
      }
    } catch (e: any) {
      error = e.message || 'Failed to load projects';
    }
  });

  async function scrollToBottom(smooth = true) {
    await tick();
    if (!messagesContainer) return;
    messagesContainer.scrollTo({
      top: messagesContainer.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto'
    });
  }

  function handleScroll() {
    if (!messagesContainer) return;
    const { scrollTop, scrollHeight, clientHeight } = messagesContainer;
    const distanceFromBottom = scrollHeight - scrollTop - clientHeight;
    userScrolledUp = distanceFromBottom > 50;
  }

  $effect(() => {
    if (messages.length > 0 && !userScrolledUp) {
      scrollToBottom();
    }
  });

  function newSession() {
    sessionId = null;
    messages = [];
    error = '';
    userScrolledUp = false;
  }

  async function sendMessage() {
    if (!input.trim() || !projectSlug || sending) return;

    const question = input.trim();
    input = '';
    error = '';
    userScrolledUp = false;

    messages = [...messages, { role: 'user', content: question, timestamp: Date.now() }];
    sending = true;
    await scrollToBottom(false);

    try {
      let answer = '';
      if (backend === 'n8n') {
        const res = await fetch(n8nWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sessionId || undefined,
            question,
            projectSlug
          })
        });
        if (!res.ok) throw new Error(`n8n webhook error: ${res.status}`);
        const data = await res.json();
        answer = data.answer || data.response || 'No response';
        sessionId = data.sessionId || sessionId;
      } else {
        const data = await fetchWithAuth<{ answer?: string; sessionId?: string }>('/api/ask', {
          method: 'POST',
          body: JSON.stringify({
            projectSlug,
            sessionId: sessionId || undefined,
            question
          })
        });
        answer = data.answer || 'No response';
        sessionId = data.sessionId || sessionId;
      }

      messages = [...messages, { role: 'assistant', content: answer, timestamp: Date.now() }];
    } catch (e: any) {
      error = e.message || 'Send failed';
      messages = messages.slice(0, -1);
      input = question;
    } finally {
      sending = false;
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  }
</script>

<div class="flex flex-col h-full gap-3">
  <!-- Controls Header -->
  <div class="card bg-base-100 shadow">
    <div class="card-body p-3">
      <div class="flex flex-wrap gap-3 items-end">
        <div class="flex-1 min-w-40">
          <label class="label py-1" for="chat-project"><span class="label-text text-xs">Project</span></label>
          <select id="chat-project" class="select select-bordered select-sm w-full" bind:value={projectSlug}>
            {#each projects as p}
              <option value={p.slug}>{p.label || p.slug}</option>
            {/each}
          </select>
        </div>
        <div class="flex-1 min-w-40">
          <label class="label py-1" for="chat-backend"><span class="label-text text-xs">Backend</span></label>
          <select id="chat-backend" class="select select-bordered select-sm w-full" bind:value={backend}>
            <option value="hermes-v2">hermes-v2 (direct)</option>
            <option value="n8n">n8n (webhook)</option>
          </select>
        </div>
        <div>
          <div class="label py-1"><span class="label-text text-xs">Session</span></div>
          <div class="flex gap-2 items-center">
            <span class="badge badge-sm {sessionId ? 'badge-info' : 'badge-ghost'}">
              {sessionId ? sessionId.slice(0, 12) : 'No session'}
            </span>
            <button class="btn btn-sm" onclick={newSession} title="Start new session">New</button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- Messages -->
  <div class="card bg-base-100 shadow flex-1 flex flex-col min-h-0 overflow-hidden">
    <div
      bind:this={messagesContainer}
      onscroll={handleScroll}
      class="flex-1 overflow-y-auto p-4 space-y-3"
    >
      {#if messages.length === 0}
        <div class="text-center text-base-content/40 py-12">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-12 w-12 mx-auto mb-3 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
          </svg>
          <p class="text-sm">Start a conversation. Messages are not persisted.</p>
        </div>
      {/if}

      {#each messages as msg}
        <div class="chat {msg.role === 'user' ? 'chat-end' : 'chat-start'}">
          <div class="chat-header text-xs opacity-60 mb-1">
            {msg.role === 'user' ? 'You' : 'Hermes'}
            <span class="ml-2">{formatClock(msg.timestamp)}</span>
          </div>
          <div class="chat-bubble {msg.role === 'user' ? 'chat-bubble-primary' : 'chat-bubble-secondary'} whitespace-pre-wrap break-words">
            {msg.content}
          </div>
        </div>
      {/each}

      {#if sending}
        <div class="chat chat-start">
          <div class="chat-header text-xs opacity-60 mb-1">Hermes</div>
          <div class="chat-bubble chat-bubble-secondary">
            <span class="loading loading-dots loading-sm"></span>
          </div>
        </div>
      {/if}

      {#if userScrolledUp}
        <div class="sticky bottom-2 flex justify-center">
          <button
            class="btn btn-circle btn-sm btn-primary shadow-lg"
            onclick={() => { userScrolledUp = false; scrollToBottom(); }}
            title="Jump to latest"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
              <path fill-rule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clip-rule="evenodd" />
            </svg>
          </button>
        </div>
      {/if}
    </div>
  </div>

  <!-- Error -->
  {#if error}
    <div class="alert alert-error">
      <span>{error}</span>
    </div>
  {/if}

  <!-- Input -->
  <div class="card bg-base-100 shadow">
    <div class="card-body p-3">
      <div class="flex gap-2 items-end">
        <textarea
          class="textarea textarea-bordered flex-1 text-sm"
          placeholder="Type your question... (Shift+Enter for new line)"
          bind:value={input}
          onkeydown={handleKeydown}
          disabled={sending || !projectSlug}
          rows="2"
        ></textarea>
        <button
          class="btn btn-primary"
          onclick={sendMessage}
          disabled={!input.trim() || !projectSlug || sending}
        >
          {#if sending}
            <span class="loading loading-spinner loading-sm"></span>
          {:else}
            Send
          {/if}
        </button>
      </div>
    </div>
  </div>
</div>