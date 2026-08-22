import { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronLeft, ChevronRight, ChevronDown, FolderGit2, Sparkles } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useLayoutStore } from '@/stores/layoutStore';
import { useAuthStore } from '@/stores/authStore';
import { navGroups, shouldShowAdvancedGroup } from '@/config';
import { fetchWithAuth } from '@/lib/api';
import {
  SHELL_HEADER_HEIGHT,
  SHELL_PANE_INSET,
  SHELL_SIDEBAR_COLLAPSED,
  SHELL_SIDEBAR_EXPANDED,
  describeNavItem,
  describeWorkspaceRoot,
} from '@/lib/shell-design';

function useNavBadges(activeProject: string | null) {
  const taskQuery = useQuery({
    // Scoped by project so the badge cannot carry the prior project's count
    // across a switch; the server still owns the real scope.
    queryKey: ['nav-task-count', activeProject],
    queryFn: () => fetchWithAuth<{ tasks: { status: string }[]; count: number }>('/api/browser-tasks?limit=50'),
    enabled: Boolean(activeProject),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    retry: 1,
  });
  // ponytail: use server count if backend returns filtered count; for now filter client-side
  const pendingCount = (taskQuery.data?.tasks ?? []).filter(
    (t) => t.status === 'pending' || t.status === 'in_progress' || t.status === 'blocked' || t.status === 'problem',
  ).length;

  return {
    'task-count': pendingCount > 0 ? pendingCount : null,
  } as const;
}

export function Sidebar({ compactMode }: { compactMode: boolean }) {
  const location = useLocation();
  const isCollapsed = useLayoutStore((s) => s.isCollapsed);
  const toggleCollapsed = useLayoutStore((s) => s.toggleCollapsed);
  const [advancedManualOpen, setAdvancedManualOpen] = useState(false);
  const activeProject = useAuthStore((s) => s.activeProject);
  const badges = useNavBadges(activeProject);
  const projects = useAuthStore((s) => s.projects);
  const workspace = describeWorkspaceRoot({ activeProject, projects });
  // One spoken name for the root, identical expanded or collapsed.
  const workspaceName = workspace.detail ? `${workspace.label} — ${workspace.detail}` : workspace.label;

  const advancedOpen = shouldShowAdvancedGroup(location.pathname, advancedManualOpen);

  const navItemVariants = {
    expanded: { opacity: 1, x: 0 },
    collapsed: { opacity: 0, x: -10 },
  };

  return (
    <TooltipProvider delayDuration={0}>
        <motion.aside
          className="fixed left-0 top-0 z-50 flex h-dvh flex-col border-r border-border bg-card transition-[width] duration-200 ease-out"
          style={{ width: isCollapsed ? SHELL_SIDEBAR_COLLAPSED : SHELL_SIDEBAR_EXPANDED }}
        >
          <div
            className="flex items-center border-b border-border"
            style={{ height: SHELL_HEADER_HEIGHT, paddingInline: SHELL_PANE_INSET - 4 }}
          >
            <motion.div className="flex items-center gap-3 min-w-0" layout>
              <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-[var(--radius)] bg-primary">
                <Sparkles aria-hidden="true" className="h-4 w-4 text-primary-foreground" />
              </div>
              <AnimatePresence>
                {!isCollapsed && (
                  <motion.div
                    initial={{ opacity: 0, width: 0 }}
                    animate={{ opacity: 1, width: 'auto' }}
                    exit={{ opacity: 0, width: 0 }}
                    transition={{ duration: 0.2 }}
                    className="overflow-hidden whitespace-nowrap"
                  >
                    {/* Brand mark, not a heading — the header owns the page h1. */}
                    <span className="text-lg font-bold text-foreground">
                      Nous
                    </span>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>

            {!compactMode && (
              <Button
                variant="ghost"
                size="icon"
                className="ml-auto flex h-7 w-7 rounded-[var(--radius)] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                onClick={toggleCollapsed}
                aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                aria-expanded={!isCollapsed}
              >
                {isCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
              </Button>
            )}
          </div>

          <div
            className="flex items-center gap-2 border-b border-border py-2"
            style={{ paddingInline: SHELL_PANE_INSET - 6 }}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                {/* Focusable but not a button: it names the active workspace
                    and performs nothing — the header owns project switching.
                    tabIndex keeps the collapsed tooltip keyboard-reachable. */}
                <div
                  tabIndex={0}
                  role="group"
                  aria-label={workspaceName}
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded-[var(--radius)] px-2 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${isCollapsed ? 'justify-center' : ''}`}
                >
                  <FolderGit2
                    aria-hidden="true"
                    className={`h-4 w-4 flex-shrink-0 ${workspace.available ? 'text-primary' : 'text-muted-foreground'}`}
                  />
                  {!isCollapsed && (
                    <span aria-hidden="true" className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold text-foreground">{workspace.label}</span>
                      {workspace.detail && (
                        <span className="block truncate text-[11px] text-muted-foreground">{workspace.detail}</span>
                      )}
                    </span>
                  )}
                </div>
              </TooltipTrigger>
              <TooltipContent side="right">{workspaceName}</TooltipContent>
            </Tooltip>
          </div>

          <nav
            aria-label="Primary"
            className="flex-1 space-y-0.5 overflow-y-auto py-2 scrollbar-thin"
            style={{ paddingInline: SHELL_PANE_INSET - 6 }}
          >
            {navGroups.map((group) => {
              const groupOpen = !group.advanced || advancedOpen || isCollapsed;
              const headerContent = (
                <>
                  <AnimatePresence>
                    {!isCollapsed && (
                      <motion.span
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="text-[11px] font-semibold text-muted-foreground/70 uppercase tracking-wider"
                      >
                        {group.label}
                      </motion.span>
                    )}
                  </AnimatePresence>
                  {!isCollapsed && group.advanced && (
                    <ChevronDown aria-hidden="true" className={`ml-auto h-3 w-3 text-muted-foreground transition-transform ${advancedOpen ? 'rotate-180' : ''}`} />
                  )}
                  {/* Workflow context: spoken with the group, no vertical cost in the compact rail. */}
                  <span className="sr-only">{group.description}</span>
                  {isCollapsed && (
                    <>
                      <span className="sr-only">{group.label}</span>
                      <div className="w-6 h-px bg-border mx-auto" aria-hidden="true" />
                    </>
                  )}
                </>
              );

              return (
              <div key={group.id} className="mt-4 first:mt-0">
                {group.advanced ? (
                  <button
                    type="button"
                    onClick={() => setAdvancedManualOpen((open) => !open)}
                    className="mb-2 flex w-full items-center gap-2 rounded-[var(--radius)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    style={{ padding: isCollapsed ? undefined : '0 0.5rem' }}
                    // The collapsed rail always renders its items, so report
                    // what is actually on screen.
                    aria-expanded={groupOpen}
                  >
                    {headerContent}
                  </button>
                ) : (
                  <div className={`mb-2 flex w-full items-center gap-2 ${isCollapsed ? 'justify-center' : 'px-2'}`}>
                    {headerContent}
                  </div>
                )}

                {groupOpen && group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = item.path === '/' ? location.pathname === '/' : location.pathname === item.path || location.pathname.startsWith(item.path + '/');
                  const nav = describeNavItem({
                    label: item.label,
                    collapsed: isCollapsed,
                    badge: item.badge === 'task-count' ? badges['task-count'] : null,
                  });

                  const linkContent = (
                    <NavLink
                      to={item.path}
                      // NavLink emits aria-current="page" from its own match.
                      aria-label={nav.ariaLabel}
                      className={`group relative flex min-h-9 items-center gap-2.5 rounded-[var(--radius)] px-2.5 py-2 transition-colors
                        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring
                        ${isCollapsed ? 'justify-center' : ''}
                        ${
                          isActive
                            ? 'bg-accent text-accent-foreground font-medium'
                            : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                        }`}
                    >
                      <span className="relative flex-shrink-0">
                        <Icon aria-hidden="true" className={`w-[18px] h-[18px] ${isActive ? 'text-foreground' : 'text-muted-foreground group-hover:text-foreground'}`} />
                        {nav.showsBadgeDot && (
                          <span
                            aria-hidden="true"
                            className="absolute -right-1 -top-0.5 h-2 w-2 rounded-full bg-primary ring-2 ring-card"
                          />
                        )}
                      </span>
                      <AnimatePresence>
                        {nav.showsInlineLabel && (
                          <motion.span
                            variants={navItemVariants}
                            initial="collapsed"
                            animate="expanded"
                            exit="collapsed"
                            className="text-sm font-medium overflow-hidden whitespace-nowrap flex-1"
                          >
                            {item.label}
                          </motion.span>
                        )}
                      </AnimatePresence>
                      {nav.showsCountBadge && (
                        <span
                          aria-hidden="true"
                          className="ml-auto flex-shrink-0 min-w-[20px] h-5 px-1.5 rounded-full bg-primary text-primary-foreground text-[11px] font-semibold flex items-center justify-center"
                        >
                          {badges['task-count']}
                        </span>
                      )}
                      {isActive && !isCollapsed && (
                        <motion.div
                          layoutId="activeIndicator"
                          className="absolute left-0 w-0.5 h-6 bg-primary rounded-full"
                          transition={{ duration: 0.2 }}
                        />
                      )}
                    </NavLink>
                  );

                  return isCollapsed ? (
                    <Tooltip key={item.id}>
                      <TooltipTrigger asChild>{linkContent}</TooltipTrigger>
                      <TooltipContent side="right" className="flex items-center gap-2">
                        {nav.ariaLabel ?? item.label}
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    <div key={item.id}>{linkContent}</div>
                  );
                })}
              </div>
              );
            })}
          </nav>
        </motion.aside>
    </TooltipProvider>
  );
}
