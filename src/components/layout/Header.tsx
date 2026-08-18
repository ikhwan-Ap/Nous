import { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { FolderGit2, ChevronDown, Moon, Sun, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuthStore } from '@/stores/authStore';
import { fetchWithAuth } from '@/lib/api';
import { switchProjectWithConfirm } from '@/lib/lifecycle';
import { useAppStore } from '@/stores/appStore';
import { getPageMeta } from '@/config';
import type { ProjectListResponse } from '@/types';
import { SHELL_HEADER_HEIGHT } from '@/lib/shell-design';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';

export function Header() {
  const location = useLocation();
  const queryClient = useQueryClient();
  const [projects, setProjects] = useState<Array<{ slug: string; label?: string }>>([]);
  const activeProject = useAuthStore((s) => s.activeProject);
  const setActiveProject = useAuthStore((s) => s.setActiveProject);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);

  useEffect(() => {
    fetchWithAuth<ProjectListResponse>('/api/project')
      .then((res) => {
        const projectList = res.known || [];
        if (!projectList.length && res.activeProject) {
          projectList.push({ slug: res.activeProject, label: res.activeProject });
        }
        setProjects(projectList);
      })
      .catch(() => setProjects([]));
  }, []);

  const meta = getPageMeta(location.pathname);

  const handleRefresh = () => {
    queryClient.invalidateQueries();
    toast.success('Reloading projected state');
  };

  const handleSwitch = async (slug: string) => {
    if (slug === activeProject) return;
    const result = await switchProjectWithConfirm(slug, (url, body) =>
      fetchWithAuth<unknown>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    if (!result.ok) {
      toast.error(`Project switch failed: ${result.error}`);
      return;
    }
    setActiveProject(result.slug);
    queryClient.invalidateQueries();
  };

  return (
    <header className="z-30 flex flex-none items-center justify-between border-b border-border bg-card px-4" style={{ height: SHELL_HEADER_HEIGHT }}>
      <div className="flex items-center gap-4">
        <div>
          <motion.h2
            key={meta.title}
            initial={{ opacity: 0, y: -5 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className="text-sm font-semibold text-foreground"
          >
            {meta.title}
          </motion.h2>
          {meta.subtitle && (
            <motion.p
              key={meta.subtitle}
              initial={{ opacity: 0, y: -5 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, delay: 0.05 }}
              className="hidden text-[11px] text-muted-foreground lg:block"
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
                  onClick={() => { void handleSwitch(p.slug); }}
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
          aria-label="Reload projected state"
          title="Reload projected state"
        >
          <RefreshCw className="w-[18px] h-[18px]" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="w-9 h-9 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {theme === 'dark' ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
        </Button>
      </div>
    </header>
  );
}
