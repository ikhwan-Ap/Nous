import { useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ClipboardList, PanelLeft, PanelRight, Columns2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ChatWindow } from '@/components/chat/ChatWindow';
import { BrowserView } from '@/components/chat/BrowserView';
import { WorkQueueRail } from '@/components/chat/WorkQueueRail';

type LayoutMode = 'chat-only' | 'browser-only' | 'split';

export function ChatPage() {
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('split');

  return (
    <div className="space-y-4">
      {/* Layout Controls */}
      <motion.div
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex items-center justify-between bg-card rounded-xl border border-border px-4 py-2"
      >
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Tampilan:</span>
          <div className="flex items-center gap-1 bg-muted rounded-lg p-0.5">
            <Button
              variant={layoutMode === 'chat-only' ? 'default' : 'ghost'}
              size="sm"
              className={`h-7 px-2.5 text-xs gap-1.5 ${
                layoutMode === 'chat-only' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              onClick={() => setLayoutMode('chat-only')}
            >
              <PanelLeft className="w-3.5 h-3.5" />
              Chat
            </Button>
            <Button
              variant={layoutMode === 'split' ? 'default' : 'ghost'}
              size="sm"
              className={`h-7 px-2.5 text-xs gap-1.5 ${
                layoutMode === 'split' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              onClick={() => setLayoutMode('split')}
            >
              <Columns2 className="w-3.5 h-3.5" />
              Split
            </Button>
            <Button
              variant={layoutMode === 'browser-only' ? 'default' : 'ghost'}
              size="sm"
              className={`h-7 px-2.5 text-xs gap-1.5 ${
                layoutMode === 'browser-only' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              onClick={() => setLayoutMode('browser-only')}
            >
              <PanelRight className="w-3.5 h-3.5" />
              Browser
            </Button>
          </div>
        </div>
        <div className="hidden items-center gap-2 sm:flex">
          <p className="text-xs text-muted-foreground">
            Chat untuk percakapan. Browser tools ada di panel Chrome CDP.
          </p>
          <Button asChild variant="outline" size="sm" className="h-7 gap-1.5 text-xs">
            <Link to="/tasks">
              <ClipboardList className="h-3.5 w-3.5" /> Tasks
            </Link>
          </Button>
        </div>
      </motion.div>

      {/* Content */}
      <div
        className={`grid gap-4 ${
          layoutMode === 'split'
            ? 'grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_22rem]'
            : 'grid-cols-1 xl:grid-cols-[minmax(0,1fr)_22rem]'
        }`}
      >
        {(layoutMode === 'chat-only' || layoutMode === 'split') && (
          <motion.div
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.3 }}
          >
            <ChatWindow />
          </motion.div>
        )}
        {(layoutMode === 'browser-only' || layoutMode === 'split') && (
          <motion.div
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.3, delay: 0.1 }}
          >
            <BrowserView />
          </motion.div>
        )}
        <motion.div
          initial={{ opacity: 0, x: 20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.3, delay: 0.15 }}
        >
          <WorkQueueRail />
        </motion.div>
      </div>
    </div>
  );
}
