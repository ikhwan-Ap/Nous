import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { fetchWithAuth } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { ChatMessage } from '@/types';

interface ChatState {
  messages: ChatMessage[];
  isTyping: boolean;
  sessionId: string | null;
  browserUrl: string;
  browserHistory: string[];
  browserHistoryIndex: number;
  isBrowserLoading: boolean;
  isInspectorOpen: boolean;
  selectedElement: ChatMessage['metadata'] | null;
  sendMessage: (content: string, type?: ChatMessage['type'], metadata?: ChatMessage['metadata']) => void;
  addMessage: (message: Omit<ChatMessage, 'id' | 'timestamp'>) => void;
  clearMessages: () => void;
  setTyping: (typing: boolean) => void;
  newSession: () => void;
  navigateToUrl: (url: string) => void;
  browserBack: () => void;
  browserForward: () => void;
  setBrowserLoading: (loading: boolean) => void;
  toggleInspector: () => void;
  selectElement: (element: ChatMessage['metadata'] | null) => void;
}

const welcomeMessage: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  type: 'text',
  content: 'Selamat datang di **Hermes Chat**. Pakai chat untuk bertanya ke Hermes. Kontrol browser ada di panel Chrome CDP sebelah kanan.',
  timestamp: new Date(),
};

function createMessage(message: Omit<ChatMessage, 'id' | 'timestamp'>): ChatMessage {
  return {
    ...message,
    id: `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    timestamp: new Date(),
  };
}

function normalizeUrl(input: string): string {
  return /^https?:\/\//i.test(input) ? input : `https://${input}`;
}

export const useChatStore = create<ChatState>()(
  persist(
    (set, get) => ({
      messages: [welcomeMessage],
      isTyping: false,
      sessionId: null,
      browserUrl: '',
      browserHistory: [],
      browserHistoryIndex: -1,
      isBrowserLoading: false,
      isInspectorOpen: false,
      selectedElement: null,

      sendMessage: async (content, type = 'text', metadata) => {
        const trimmed = content.trim();
        if (!trimmed) return;

        const userMessage = createMessage({ role: 'user', type, content: trimmed, metadata });
        set((state) => ({ messages: [...state.messages, userMessage], isTyping: true }));

        try {
          const projectSlug = useAuthStore.getState().activeProject;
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
            messages: state.messages.slice(0, -1),
            isTyping: false,
          }));
          throw new Error(message);
        }
      },

      addMessage: (message) => set((state) => ({ messages: [...state.messages, createMessage(message)] })),
      clearMessages: () => set({ messages: [welcomeMessage] }),
      setTyping: (typing) => set({ isTyping: typing }),
      newSession: () => set({ messages: [welcomeMessage], sessionId: null, isTyping: false }),

      navigateToUrl: (input) => {
        const url = normalizeUrl(input);
        set((state) => ({
          browserUrl: url,
          browserHistory: [...state.browserHistory.slice(0, state.browserHistoryIndex + 1), url],
          browserHistoryIndex: state.browserHistoryIndex + 1,
          isBrowserLoading: true,
        }));
      },

      browserBack: () => {
        const { browserHistoryIndex, browserHistory } = get();
        if (browserHistoryIndex <= 0) return;
        const nextIndex = browserHistoryIndex - 1;
        set({ browserHistoryIndex: nextIndex, browserUrl: browserHistory[nextIndex], isBrowserLoading: true });
      },

      browserForward: () => {
        const { browserHistoryIndex, browserHistory } = get();
        if (browserHistoryIndex >= browserHistory.length - 1) return;
        const nextIndex = browserHistoryIndex + 1;
        set({ browserHistoryIndex: nextIndex, browserUrl: browserHistory[nextIndex], isBrowserLoading: true });
      },

      setBrowserLoading: (loading) => set({ isBrowserLoading: loading }),
      toggleInspector: () => set((state) => ({ isInspectorOpen: !state.isInspectorOpen })),
      selectElement: (element) => set({ selectedElement: element }),
    }),
    {
      name: 'chat-storage',
      partialize: (state) => ({ messages: state.messages, sessionId: state.sessionId }),
    }
  )
);
