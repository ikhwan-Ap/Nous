import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { AlertTriangle, Camera, FileText, Globe, Loader2, MousePointerClick, Plus, RefreshCw, Wifi } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { fetchWithAuth } from '@/lib/api';

type BrowserStatus = { ok: true; connected: boolean; connectedAt: string | null; url: string | null };
type BrowserRead = { ok: true; text: string; url: string; title: string };
type BrowserSelection = {
  id: string;
  selector: string;
  textContent: string | null;
  pageUrl: string | null;
  pageTitle: string | null;
  evidencePaths: Record<string, string>;
  createdAt: string;
};

type SelectionResponse = { ok: true; selection: BrowserSelection | null };

function toLocalUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function isDashboardUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.hostname === 'localhost' || url.hostname === '127.0.0.1') && url.port === '3100';
  } catch {
    return false;
  }
}

export function BrowserView() {
  const queryClient = useQueryClient();
  const statusQuery = useQuery({
    queryKey: ['browser-status'],
    queryFn: () => fetchWithAuth<BrowserStatus>('/api/browser/status'),
    refetchInterval: 5000,
  });

  const [urlInput, setUrlInput] = useState('http://localhost:3100');
  const [pageText, setPageText] = useState<BrowserRead | null>(null);
  const [screenshotPath, setScreenshotPath] = useState('');
  const [selection, setSelection] = useState<BrowserSelection | null>(null);
  const [instruction, setInstruction] = useState('');

  const refreshStatus = () => queryClient.invalidateQueries({ queryKey: ['browser-status'] });

  const connectMutation = useMutation({
    mutationFn: () => fetchWithAuth('/api/browser/connect', { method: 'POST', body: JSON.stringify({ pmApproved: true }) }),
    onSuccess: () => { toast.success('Browser connected'); refreshStatus(); },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Browser connect failed'),
  });

  const navigateMutation = useMutation({
    mutationFn: (url: string) => fetchWithAuth('/api/browser/navigate', { method: 'POST', body: JSON.stringify({ url, pmApproved: true }) }),
    onSuccess: () => { toast.success('Navigation sent to Chrome'); refreshStatus(); },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Navigation failed'),
  });

  const readMutation = useMutation({
    mutationFn: () => fetchWithAuth<BrowserRead>('/api/browser/read', { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: (data) => setPageText(data),
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Read failed'),
  });

  const screenshotMutation = useMutation({
    mutationFn: () => fetchWithAuth<{ ok: true; path: string }>('/api/browser/screenshot', { method: 'POST', body: JSON.stringify({ pmApproved: true }) }),
    onSuccess: (data) => { setScreenshotPath(data.path); toast.success('Screenshot captured'); },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Screenshot failed'),
  });

  const selectModeMutation = useMutation({
    mutationFn: () => fetchWithAuth('/api/browser/select-mode', { method: 'POST', body: JSON.stringify({ pmApproved: true }) }),
    onSuccess: () => toast.success('Select mode enabled in controlled Chrome'),
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Select mode failed'),
  });

  const selectionMutation = useMutation({
    mutationFn: () => fetchWithAuth<SelectionResponse>('/api/browser/selection'),
    onSuccess: (data) => {
      setSelection(data.selection);
      if (!data.selection) toast.info('No unconsumed selection found');
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Selection lookup failed'),
  });

  const taskMutation = useMutation({
    mutationFn: () => fetchWithAuth<{ task: { id: string } }>('/api/browser/tasks', {
      method: 'POST',
      body: JSON.stringify({ selectionId: selection?.id, instruction, createdBy: 'PM', priority: 'normal', pmApproved: true }),
    }),
    onSuccess: (data) => {
      toast.success(`Task created: ${data.task.id}`);
      setInstruction('');
      queryClient.invalidateQueries({ queryKey: ['browser-tasks-list'] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Task creation failed'),
  });

  const status = statusQuery.data;
  const busy = connectMutation.isPending || navigateMutation.isPending || readMutation.isPending || screenshotMutation.isPending || selectModeMutation.isPending;
  const selectingDashboard = isDashboardUrl(status?.url);

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, delay: 0.1 }}
      className="bg-card rounded-xl border border-border overflow-hidden flex flex-col h-[calc(100vh-8rem)]"
    >
      <div className="bg-muted border-b border-border px-3 py-3 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <div className={`w-2.5 h-2.5 rounded-full ${status?.connected ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">Chrome CDP</p>
              <p className="text-[11px] text-muted-foreground truncate">
                {statusQuery.isLoading ? 'Checking connection...' : status?.connected ? status.url || 'Connected' : 'Not connected. Start Chrome on port 9222.'}
              </p>
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={() => connectMutation.mutate()} disabled={status?.connected || connectMutation.isPending}>
            {connectMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wifi className="w-3.5 h-3.5" />}
            Connect
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex-1 flex items-center bg-card rounded-lg border border-border px-3 py-1.5 gap-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20 transition-all">
            <Globe className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
            <Input
              value={urlInput}
              onChange={(event) => setUrlInput(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') navigateMutation.mutate(toLocalUrl(urlInput)); }}
              placeholder="localhost URL..."
              className="border-0 bg-transparent p-0 h-6 text-sm focus-visible:ring-0 focus-visible:ring-offset-0"
            />
          </div>
          <Button size="sm" onClick={() => navigateMutation.mutate(toLocalUrl(urlInput))} disabled={!status?.connected || navigateMutation.isPending || !urlInput.trim()}>
            {navigateMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Go
          </Button>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => readMutation.mutate()} disabled={!status?.connected || readMutation.isPending}>
            <FileText className="w-3.5 h-3.5" /> Read page
          </Button>
          <Button size="sm" variant="outline" onClick={() => screenshotMutation.mutate()} disabled={!status?.connected || screenshotMutation.isPending}>
            <Camera className="w-3.5 h-3.5" /> Screenshot
          </Button>
          <Button size="sm" variant="outline" onClick={() => selectModeMutation.mutate()} disabled={!status?.connected || selectModeMutation.isPending}>
            <MousePointerClick className="w-3.5 h-3.5" /> Select mode
          </Button>
          <Button size="sm" variant="outline" onClick={() => selectionMutation.mutate()} disabled={selectionMutation.isPending}>
            <MousePointerClick className="w-3.5 h-3.5" /> Latest selection
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto bg-background p-4 space-y-4">
        {statusQuery.isError && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
            {statusQuery.error instanceof Error ? statusQuery.error.message : 'Failed to load browser status'}
          </div>
        )}

        {!status?.connected && !statusQuery.isLoading && (
          <div className="rounded-xl border border-border bg-card p-6 text-center">
            <Globe className="w-12 h-12 text-muted-foreground/50 mx-auto mb-3" />
            <h3 className="text-sm font-semibold text-foreground">Browser not connected</h3>
            <p className="text-sm text-muted-foreground mt-2">
              Start Chrome with <code className="rounded bg-muted px-1 py-0.5">--remote-debugging-port=9222 --remote-debugging-address=127.0.0.1</code>, then connect.
            </p>
          </div>
        )}

        {status?.connected && (
          <div className="rounded-xl border border-border bg-card p-4">
            <h3 className="text-sm font-semibold text-foreground">Live browser session</h3>
            <p className="text-sm text-muted-foreground mt-1">
              This controls the external Chrome CDP page, not an embedded iframe inside this card. Localhost URLs only.
            </p>
            {busy && <p className="text-xs text-muted-foreground mt-2">Working...</p>}
          </div>
        )}

        {selectingDashboard && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-700 dark:text-amber-300">
            <div className="flex gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <div>
                <p className="font-medium">Controlled Chrome is currently showing the dashboard.</p>
                <p className="mt-1 text-xs">
                  Select Element will appear on that Chrome page, so it can look like it is outside the browser panel. Navigate the controlled Chrome to the target app/page first, or use a separate debug Chrome window for browsing.
                </p>
              </div>
            </div>
          </div>
        )}

        {pageText && (
          <div className="rounded-xl border border-border bg-card p-4 space-y-2">
            <div>
              <h3 className="text-sm font-semibold text-foreground">Page text</h3>
              <p className="text-xs text-muted-foreground truncate">{pageText.title || pageText.url}</p>
            </div>
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 text-xs text-muted-foreground">{pageText.text || 'No visible text.'}</pre>
          </div>
        )}

        {screenshotPath && (
          <div className="rounded-xl border border-border bg-card p-4">
            <h3 className="text-sm font-semibold text-foreground">Screenshot captured</h3>
            <p className="text-xs text-muted-foreground break-all mt-1">{screenshotPath}</p>
          </div>
        )}

        <div className="rounded-xl border border-border bg-card p-4 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Selection to task</h3>
            <p className="text-sm text-muted-foreground">
              Click Select mode here, choose an element in the controlled Chrome page, then fetch the latest selection.
            </p>
          </div>
          {selection ? (
            <div className="rounded-lg border border-border bg-muted p-3 text-xs text-muted-foreground space-y-1">
              <p><span className="font-medium text-foreground">#{selection.id}</span> {selection.selector}</p>
              <p className="truncate">{selection.textContent || selection.pageTitle || selection.pageUrl || 'Selection captured'}</p>
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">No selection loaded.</p>
          )}
          <Textarea
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            placeholder="Instruction for agent..."
            className="min-h-20"
          />
          <Button onClick={() => taskMutation.mutate()} disabled={!selection || !instruction.trim() || taskMutation.isPending}>
            {taskMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            Create browser task
          </Button>
        </div>
      </div>
    </motion.div>
  );
}
