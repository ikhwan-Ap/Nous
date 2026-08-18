import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Bell, PanelLeft, Columns2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ChatWindow } from '@/components/chat/ChatWindow';
import { BrowserView } from '@/components/chat/BrowserView';
import { TaskCardBar } from '@/components/chat/TaskCardBar';
import { fetchWithAuth } from '@/lib/api';
import { toast } from 'sonner';

type LayoutMode = 'chat-only' | 'browser-only' | 'split';
type TaskStatus = 'pending' | 'in_progress' | 'done' | 'problem' | 'blocked' | 'cancelled';
interface BrowserTask { id: string; instruction: string; status: TaskStatus; updatedAt: string; }
interface TasksResponse { tasks: BrowserTask[]; count: number; }

const terminalStatuses = new Set<TaskStatus>(['done', 'problem', 'blocked', 'cancelled']);

export function ChatPage() {
  // Default to chat-only: embedded browser control is not implemented yet
  // (BrowserView renders an unavailable panel until the backend exposes a
  // verified controlled session + explicit target + scope-limited approval).
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('chat-only');
  const [lastSeenTaskCount, setLastSeenTaskCount] = useState(0);

  const notifQuery = useQuery({
    queryKey: ['browser-tasks-notif'],
    queryFn: () => fetchWithAuth<TasksResponse>('/api/browser-tasks?limit=50'),
    refetchInterval: 10_000,
  });

  const recentlyDone = (notifQuery.data?.tasks || []).filter(
    (t) => terminalStatuses.has(t.status) && Date.now() - new Date(t.updatedAt).getTime() < 60_000
  );

  useEffect(() => {
    if (recentlyDone.length > lastSeenTaskCount) {
      const newOnes = recentlyDone.slice(lastSeenTaskCount);
      newOnes.forEach((t) => toast.success(`Task done: ${t.instruction.slice(0, 60)}`));
      setLastSeenTaskCount(recentlyDone.length);
    } else if (recentlyDone.length < lastSeenTaskCount) {
      setLastSeenTaskCount(recentlyDone.length);
    }
  }, [recentlyDone.length]);

  return (
    <div className="flex flex-col h-full gap-2">
      {/* Top bar: layout switch + notif */}
      <div className="flex items-center justify-between bg-card rounded-lg border border-border px-3 py-1.5 flex-shrink-0">
        <div className="flex items-center gap-1.5">
          <div className="flex items-center gap-0.5 bg-muted rounded-md p-0.5">
            <Button
              variant="ghost"
              size="sm"
              className={`h-6 px-2 text-xs gap-1.5 ${
                layoutMode === 'chat-only' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              onClick={() => setLayoutMode('chat-only')}
            >
              <PanelLeft className="w-3.5 h-3.5" />
              Chat
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className={`h-6 px-2 text-xs gap-1.5 ${
                layoutMode === 'split' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              onClick={() => setLayoutMode('split')}
            >
              <Columns2 className="w-3.5 h-3.5" />
              Split
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className={`h-6 px-2 text-xs gap-1.5 ${
                layoutMode === 'browser-only' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              onClick={() => setLayoutMode('browser-only')}
            >
              <Columns2 className="w-3.5 h-3.5" />
              Browser Panel
            </Button>
          </div>
        </div>

        {recentlyDone.length > 0 && (
          <Badge variant="outline" className="gap-1.5 text-xs h-6 border-emerald-500/40 text-emerald-600">
            <Bell className="h-3 w-3" />
            {recentlyDone.length} done
          </Badge>
        )}
      </div>

      {/* Task strip — hidden in full browser mode */}
      {layoutMode !== 'browser-only' && (
        <div className="flex-shrink-0">
          <TaskCardBar />
        </div>
      )}

      {/* Content */}
      {layoutMode === 'browser-only' ? (
        <motion.div
          initial={{ opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.2 }}
          className="flex-1 min-h-0"
        >
          <BrowserView />
        </motion.div>
      ) : (
        <div
          className={`grid gap-2 flex-1 min-h-0 ${
            layoutMode === 'split'
              ? 'grid-cols-1 xl:grid-cols-2'
              : 'grid-cols-1'
          }`}
        >
          {(layoutMode === 'chat-only' || layoutMode === 'split') && (
            <motion.div
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.2 }}
              className="min-h-0"
            >
              <ChatWindow />
            </motion.div>
          )}
          {layoutMode === 'split' && (
            <motion.div
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.2, delay: 0.05 }}
              className="min-h-0"
            >
              <BrowserView />
            </motion.div>
          )}
        </div>
      )}
    </div>
  );
}
