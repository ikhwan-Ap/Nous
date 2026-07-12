import { useState, useRef, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Send,
  Globe,
  MousePointerClick,
  Camera,
  Terminal,
  Wifi,
  Gauge,
  Database,
  Loader2,
  Bot,
  User,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useChatStore } from '@/stores/chatStore';
import type { ChatMessage } from '@/types';

const toolIcons: Record<string, React.ElementType> = {
  selector: MousePointerClick,
  screenshot: Camera,
  console: Terminal,
  network: Wifi,
  performance: Gauge,
  storage: Database,
};

type BrowserMeta = { url: string; status?: string };
type ToolMeta = { toolName: string; status?: string };

function isBrowserMeta(metadata: ChatMessage['metadata']): metadata is BrowserMeta {
  return !!metadata && typeof metadata.url === 'string';
}

function isToolMeta(metadata: ChatMessage['metadata']): metadata is ToolMeta {
  return !!metadata && typeof metadata.toolName === 'string';
}

function MessageBubble({ message, index }: { message: ChatMessage; index: number }) {
  const isUser = message.role === 'user';
  const isSystem = message.role === 'system';
  const isBrowser = message.type === 'browser';
  const isTool = message.type === 'tool';

  return (
    <motion.div
      initial={{ opacity: 0, y: 10, scale: 0.95 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.3, delay: Math.min(index * 0.03, 0.3) }}
      className={`flex gap-3 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}
    >
      {/* Avatar */}
      <div
        className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
          isUser
            ? 'bg-primary'
            : isSystem
            ? 'bg-muted'
            : 'bg-primary'
        }`}
      >
        {isUser ? (
          <User className="w-4 h-4 text-white" />
        ) : (
          <Bot className={`w-4 h-4 ${isSystem ? 'text-muted-foreground' : 'text-white'}`} />
        )}
      </div>

      {/* Message Content */}
      <div className={`flex-1 max-w-[80%] ${isUser ? 'text-right' : 'text-left'}`}>
        <div
          className={`inline-block text-left rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
            isUser
              ? 'bg-primary text-white rounded-tr-sm'
              : isSystem
              ? 'bg-muted text-muted-foreground border border-border'
              : 'bg-card border border-border text-foreground shadow-sm rounded-tl-sm'
          }`}
        >
          {isBrowser && message.metadata && 'url' in message.metadata && (
            <div className="mb-2 p-2 bg-muted rounded-lg border border-border">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Globe className="w-3 h-3" aria-hidden="true" />
                <span className="truncate">{isBrowserMeta(message.metadata) ? message.metadata.url : ''}</span>
                <span
                  className={`ml-auto w-2 h-2 rounded-full ${
                    isBrowserMeta(message.metadata) && message.metadata.status === 'loaded'
                      ? 'bg-emerald-500'
                      : isBrowserMeta(message.metadata) && message.metadata.status === 'error'
                      ? 'bg-red-500'
                      : 'bg-amber-500 animate-pulse'
                  }`}
                  role="status"
                  aria-label={isBrowserMeta(message.metadata) ? message.metadata.status : 'loading'}
                />
              </div>
            </div>
          )}

          {isTool && message.metadata && 'toolName' in message.metadata && (
            <div className="flex items-center gap-2 mb-1">
              {(() => {
                const toolName = isToolMeta(message.metadata) ? message.metadata.toolName : '';
                const ToolIcon = toolIcons[toolName] || Terminal;
                return <ToolIcon className="w-4 h-4 text-primary" />;
              })()}
              <span className="font-medium text-primary">{isToolMeta(message.metadata) ? message.metadata.toolName : ''}</span>
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                  isToolMeta(message.metadata) && message.metadata.status === 'completed'
                    ? 'bg-emerald-100 text-emerald-700'
                    : isToolMeta(message.metadata) && message.metadata.status === 'error'
                    ? 'bg-red-100 text-red-700'
                    : 'bg-amber-100 text-amber-700 animate-pulse'
                }`}
              >
                {isToolMeta(message.metadata) ? message.metadata.status : ''}
              </span>
            </div>
          )}

          <div className="whitespace-pre-line">{message.content}</div>
        </div>
        <p className="text-[10px] text-muted-foreground mt-1 px-1">
          {new Date(message.timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
        </p>
      </div>
    </motion.div>
  );
}

export function ChatWindow() {
  const { messages, isTyping, sessionId, sendMessage, newSession } = useChatStore();
  const [inputValue, setInputValue] = useState('');
  const [userScrolledUp, setUserScrolledUp] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (scrollRef.current && !userScrolledUp) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isTyping, userScrolledUp]);

  // ponytail: basic throttle via ref; upgrade to lodash.throttle if scroll perf degrades
  const scrollThrottleRef = useRef(false);
  const handleScroll = useCallback(() => {
    if (!scrollRef.current || scrollThrottleRef.current) return;
    scrollThrottleRef.current = true;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    const newScrolledUp = scrollHeight - scrollTop - clientHeight > 50;
    if (newScrolledUp !== userScrolledUp) setUserScrolledUp(newScrolledUp);
    setTimeout(() => { scrollThrottleRef.current = false; }, 100);
  }, [userScrolledUp]);

  const jumpLatest = () => {
    setUserScrolledUp(false);
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
  };

  const handleSend = async () => {
    const question = inputValue.trim();
    if (!question || isTyping) return;
    setInputValue('');
    setUserScrolledUp(false);
    try {
      await sendMessage(question);
    } catch (error) {
      setInputValue(question);
      const message = error instanceof Error ? error.message : 'Send failed';
      useChatStore.getState().addMessage({ role: 'system', type: 'text', content: message });
    }
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="flex flex-col h-full bg-card rounded-xl border border-border overflow-hidden">
        {/* Chat Header */}
        <div className="px-5 py-3 border-b border-border flex items-center justify-between bg-card">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center">
              <Bot className="w-4 h-4 text-white" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-foreground">Hermes</h3>
              <div className="flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 bg-emerald-500 rounded-full" />
                <span className="text-[10px] text-muted-foreground">
                  {sessionId ? `Session aktif` : 'Session baru'}
                </span>
              </div>
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={newSession} disabled={isTyping}>
            Reset
          </Button>
        </div>

        {/* Messages Area */}
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto p-4"
        >
          <div className="space-y-4">
            {messages.map((message, index) => (
              <MessageBubble key={message.id} message={message} index={index} />
            ))}

            {/* Typing Indicator */}
            <AnimatePresence>
              {isTyping && (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className="flex gap-3"
                >
                  <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center flex-shrink-0">
                    <Bot className="w-4 h-4 text-white" />
                  </div>
                  <div className="bg-card border border-border rounded-2xl rounded-tl-sm px-4 py-3 shadow-sm">
                    <div className="flex gap-1">
                      <span className="w-2 h-2 bg-muted rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                      <span className="w-2 h-2 bg-muted rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                      <span className="w-2 h-2 bg-muted rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {userScrolledUp && (
            <button
              onClick={jumpLatest}
              className="sticky bottom-2 left-full ml-auto flex items-center gap-1 rounded-full bg-primary text-primary-foreground px-3 py-1 text-xs shadow-md hover:bg-primary/90"
            >
              ↓ Latest
            </button>
          )}
        </div>

        {/* Input Area */}
        <div className="p-4 border-t border-border bg-card">
          <div className="flex items-end gap-2">
            <Textarea
              ref={inputRef}
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Tanya Hermes..."
              className="flex-1 min-h-[40px] max-h-32 resize-none bg-muted border-border focus:bg-card text-sm"
              rows={1}
            />
            <Button
              onClick={handleSend}
              disabled={!inputValue.trim() || isTyping}
              className="h-10 px-4 bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm"
            >
              {isTyping ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
            </Button>
          </div>
          <p className="text-[10px] text-muted-foreground mt-2 text-center">
            Tekan Enter untuk mengirim, Shift+Enter untuk baris baru
          </p>
        </div>
    </div>
  );
}
