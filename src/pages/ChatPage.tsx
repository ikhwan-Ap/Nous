import { BrowserView } from '@/components/chat/BrowserView';
import { TaskCardBar } from '@/components/chat/TaskCardBar';

export function ChatPage() {
  return (
    <div className="flex flex-col h-full gap-2">
      <div className="flex-shrink-0">
        <TaskCardBar />
      </div>
      <div className="flex-1 min-h-0">
        <BrowserView />
      </div>
    </div>
  );
}
