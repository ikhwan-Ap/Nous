import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { fetchWithAuth } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { ChatMessage } from '@/types';

interface ChatState {
  messages: ChatMessage[];
  isTyping: boolean;
  sessionId: string | null;
  sendMessage: (content: string, type?: ChatMessage['type'], metadata?: ChatMessage['metadata']) => Promise<void>;
  addMessage: (message: Omit<ChatMessage, 'id' | 'timestamp'>) => void;
  clearMessages: () => void;
  setTyping: (typing: boolean) => void;
  newSession: () => void;
}

const welcomeMessage: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  type: 'text',
  content: `👋 **Selamat datang di Hermes.**

Beberapa hal yang bisa kamu tanyakan:
• "Apa task yang pending?" — cek status kerja
• "Review file X" — minta review code
• "Jelaskan flow Y" — pahami arsitektur

Browser controls ada di panel **Chrome CDP** sebelah kanan. Connect Chrome dulu, lalu navigate/select element.`,
  timestamp: new Date(),
};

function createMessage(message: Omit<ChatMessage, 'id' | 'timestamp'>): ChatMessage {
  return {
    ...message,
    id: `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    timestamp: new Date(),
  };
}

export const useChatStore = create<ChatState>()(
  persist(
    (set, get) => ({
      messages: [welcomeMessage],
      isTyping: false,
      sessionId: null,

      sendMessage: async (content, type = 'text', metadata) => {
        const trimmed = content.trim();
        if (!trimmed) return;

        const projectSlug = useAuthStore.getState().activeProject;
        if (!projectSlug) throw new Error('No active project selected');

        const userMessage = createMessage({ role: 'user', type, content: trimmed, metadata });
        set((state) => ({ messages: [...state.messages, userMessage], isTyping: true }));

        try {
          const currentSessionId = get().sessionId;
          const data = await fetchWithAuth<{ answer?: string; sessionId?: string }>('/api/ask', {
            method: 'POST',
            body: JSON.stringify({
              projectSlug,
              sessionId: currentSessionId || undefined,
              question: trimmed,
            }),
          });
          set((state) => ({
            messages: [
              ...state.messages,
              createMessage({ role: 'assistant', type: 'text', content: data.answer || 'No response' }),
            ],
            isTyping: false,
            sessionId: data.sessionId || state.sessionId,
          }));
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Send failed';
          set((state) => ({
            messages: [
              ...state.messages,
              createMessage({ role: 'system', type: 'text', content: `⚠️ ${message}` }),
            ],
            isTyping: false,
          }));
          throw new Error(message);
        }
      },

      addMessage: (message) => set((state) => ({ messages: [...state.messages, createMessage(message)] })),
      clearMessages: () => set({ messages: [welcomeMessage] }),
      setTyping: (typing) => set({ isTyping: typing }),
      newSession: () => set({ messages: [welcomeMessage], sessionId: null, isTyping: false }),
    }),
    {
      name: 'chat-storage',
      partialize: (state) => ({ messages: state.messages, sessionId: state.sessionId }),
      // ponytail: rehydrate Date from JSON string; upgrade to zod parse if schema grows
      merge: (persisted, current) => {
        const p = persisted as Partial<ChatState> | undefined;
        return {
          ...current,
          ...p,
          messages: (p?.messages ?? current.messages).map((m) => ({
            ...m,
            timestamp: new Date(m.timestamp),
          })),
        };
      },
    }
  )
);
