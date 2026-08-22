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
import { SHELL_HEADER_HEIGHT, SHELL_PANE_INSET, headerHeadingLevel } from '@/lib/shell-design';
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
  // Pages that own an <h1> keep it; the header steps down to <h2> there.
  const HeadingTag = motion[headerHeadingLevel(location.pathname)];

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
    <header
      className="z-30 flex flex-none items-center justify-between border-b border-border bg-card"
      style={{ height: SHELL_HEADER_HEIGHT, paddingInline: SHELL_PANE_INSET }}
    >
      <div className="flex min-w-0 items-center gap-4">
        <div className="min-w-0">
          <HeadingTag
            key={meta.title}
            initial={{ opacity: 0, y: -5 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className="truncate text-sm font-semibold text-foreground"
          >
            {meta.title}
          </HeadingTag>
          {meta.subtitle && (
            <motion.p
              key={meta.subtitle}
              initial={{ opacity: 0, y: -5 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, delay: 0.05 }}
              className="hidden truncate text-[11px] text-muted-foreground lg:block"
            >
              {meta.subtitle}
            </motion.p>
          )}
        </div>

        {projects.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="hidden h-8 gap-2 rounded-[var(--radius)] md:flex"
                aria-label={`Active project: ${activeProject}. Switch project`}
              >
                <FolderGit2 aria-hidden="true" className="h-3.5 w-3.5" />
                <span className="text-xs font-medium">{activeProject}</span>
                <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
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
                  <FolderGit2 aria-hidden="true" className="mr-2 h-4 w-4" />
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
          className="h-8 w-8 rounded-[var(--radius)] text-muted-foreground hover:text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          onClick={handleRefresh}
          aria-label="Reload projected state"
          title="Reload projected state"
        >
          <RefreshCw aria-hidden="true" className="h-[18px] w-[18px]" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 rounded-[var(--radius)] text-muted-foreground hover:text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {theme === 'dark'
            ? <Sun aria-hidden="true" className="h-[18px] w-[18px]" />
            : <Moon aria-hidden="true" className="h-[18px] w-[18px]" />}
        </Button>
      </div>
    </header>
  );
}
