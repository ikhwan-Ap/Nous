import { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Menu, FolderGit2, ChevronDown, KeyRound, Check, Moon, Sun, RefreshCw, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useLayoutStore } from '@/stores/layoutStore';
import { useAuthStore } from '@/stores/authStore';
import { fetchWithAuth } from '@/lib/api';
import { useAppStore } from '@/stores/appStore';
import { getPageMeta } from '@/config';
import type { ProjectListResponse } from '@/types';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';

export function Header() {
  const location = useLocation();
  const queryClient = useQueryClient();
  const [projects, setProjects] = useState<Array<{ slug: string; label?: string }>>([]);
  const [tokenDraft, setTokenDraft] = useState('');
  const [tokenDialogOpen, setTokenDialogOpen] = useState(false);
  const toggleMobile = useLayoutStore((s) => s.toggleMobile);
  const activeProject = useAuthStore((s) => s.activeProject);
  const setActiveProject = useAuthStore((s) => s.setActiveProject);
  const token = useAuthStore((s) => s.token);
  const setToken = useAuthStore((s) => s.setToken);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);

  useEffect(() => {
    if (!token) return;
    fetchWithAuth<ProjectListResponse>('/api/project')
      .then((res) => {
        const projectList = res.known || [];
        if (!projectList.length && res.activeProject) {
          projectList.push({ slug: res.activeProject, label: res.activeProject });
        }
        setProjects(projectList);
      })
      .catch(() => setProjects([]));
  }, [token]);

  const meta = getPageMeta(location.pathname);

  const handleTokenDialogOpenChange = (open: boolean) => {
    setTokenDialogOpen(open);
    if (open) setTokenDraft(token);
  };

  const handleSaveToken = () => {
    setToken(tokenDraft.trim());
    setTokenDialogOpen(false);
    toast.success('API token saved');
  };

  const handleResetToken = () => {
    setToken('');
    setTokenDraft('');
    setTokenDialogOpen(false);
    toast.success('API token cleared');
  };

  const handleRefresh = () => {
    queryClient.invalidateQueries();
    toast.success('Dashboard refreshed');
  };

  const handleExportCache = () => {
    const data = JSON.stringify(queryClient.getQueryCache().findAll().map((q) => ({
      queryKey: q.queryKey,
      state: q.state,
    })), null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'hermes-query-cache.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <header className="h-16 bg-background/80 backdrop-blur-md border-b border-border flex items-center justify-between px-4 lg:px-6 sticky top-0 z-30">
      <div className="flex items-center gap-4">
        <Button
          variant="ghost"
          size="icon"
          className="lg:hidden w-9 h-9 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent"
          onClick={toggleMobile}
        >
          <Menu className="w-5 h-5" />
        </Button>

        <div>
          <motion.h2
            key={meta.title}
            initial={{ opacity: 0, y: -5 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className="text-lg font-bold text-foreground"
          >
            {meta.title}
          </motion.h2>
          {meta.subtitle && (
            <motion.p
              key={meta.subtitle}
              initial={{ opacity: 0, y: -5 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, delay: 0.05 }}
              className="text-xs text-muted-foreground hidden sm:block"
            >
              {meta.subtitle}
            </motion.p>
          )}
        </div>

        {projects.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="h-8 gap-2 hidden md:flex">
                <FolderGit2 className="w-3.5 h-3.5" />
                <span className="text-xs font-medium">{activeProject}</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuLabel className="text-xs text-muted-foreground">Switch Project</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {projects.map((p) => (
                <DropdownMenuItem
                  key={p.slug}
                  onClick={() => setActiveProject(p.slug)}
                  className={`cursor-pointer ${activeProject === p.slug ? 'bg-accent text-accent-foreground' : ''}`}
                >
                  <FolderGit2 className="w-4 h-4 mr-2" />
                  {p.label || p.slug}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          className="w-9 h-9 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent"
          onClick={handleRefresh}
          title="Refresh dashboard data"
        >
          <RefreshCw className="w-[18px] h-[18px]" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="w-9 h-9 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent"
          onClick={handleExportCache}
          title="Export query cache"
        >
          <Download className="w-[18px] h-[18px]" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="w-9 h-9 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent"
          onClick={toggleTheme}
          title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {theme === 'dark' ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
        </Button>

        <Dialog open={tokenDialogOpen} onOpenChange={handleTokenDialogOpenChange}>
          <DialogTrigger asChild>
            <Button variant="outline" size="sm" className="h-8 gap-2">
              <KeyRound className="w-3.5 h-3.5" />
              <span className="text-xs font-medium hidden sm:inline">
                {token ? 'Token' : 'Set Token'}
              </span>
              {token && <Check className="w-3 h-3 text-emerald-500" />}
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>API Token</DialogTitle>
              <DialogDescription>
                Hermes backend requires a bearer token. Paste it below — it will be stored in localStorage.
              </DialogDescription>
            </DialogHeader>
            <Input
              type="password"
              placeholder="Paste API token..."
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSaveToken();
              }}
            />
            <DialogFooter className="flex gap-2">
              <Button variant="outline" onClick={handleResetToken} className="mr-auto">
                Reset Token
              </Button>
              <Button onClick={handleSaveToken} disabled={!tokenDraft.trim()}>
                Save Token
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </header>
  );
}
