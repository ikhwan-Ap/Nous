import { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronLeft, ChevronRight, ChevronDown, Sparkles } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useLayoutStore } from '@/stores/layoutStore';
import { navGroups, shouldShowAdvancedGroup } from '@/config';
import { fetchWithAuth } from '@/lib/api';
import { SHELL_HEADER_HEIGHT, SHELL_SIDEBAR_COLLAPSED, SHELL_SIDEBAR_EXPANDED } from '@/lib/shell-design';

function useNavBadges() {
  const taskQuery = useQuery({
    queryKey: ['nav-task-count'],
    queryFn: () => fetchWithAuth<{ tasks: { status: string }[]; count: number }>('/api/browser-tasks?limit=50'),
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
  const badges = useNavBadges();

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
          <div className="flex items-center border-b border-border px-3" style={{ height: SHELL_HEADER_HEIGHT }}>
            <motion.div className="flex items-center gap-3 min-w-0" layout>
              <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-[var(--radius)] bg-primary">
                <Sparkles className="h-4 w-4 text-primary-foreground" />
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
                    <h1 className="text-lg font-bold text-foreground">
                      Nous
                    </h1>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>

            {!compactMode && (
              <Button
                variant="ghost"
                size="icon"
                className="ml-auto flex h-7 w-7 rounded-[var(--radius)] text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={toggleCollapsed}
                aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              >
                {isCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
              </Button>
            )}
          </div>

          <nav className="flex-1 space-y-0.5 overflow-y-auto px-2.5 py-2 scrollbar-thin">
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
                    <ChevronDown className={`ml-auto h-3 w-3 text-muted-foreground transition-transform ${advancedOpen ? 'rotate-180' : ''}`} />
                  )}
                  {isCollapsed && <div className="w-6 h-px bg-border mx-auto" />}
                </>
              );

              return (
              <div key={group.id} className="mt-4 first:mt-0">
                {group.advanced ? (
                  <button
                    type="button"
                    onClick={() => setAdvancedManualOpen((open) => !open)}
                    className="mb-2 flex w-full items-center gap-2 cursor-pointer"
                    style={{ padding: isCollapsed ? undefined : '0 0.5rem' }}
                    aria-expanded={advancedOpen}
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

                  const linkContent = (
                    <NavLink
                      to={item.path}
                      className={`group relative flex min-h-9 items-center gap-2.5 rounded-[var(--radius)] px-2.5 py-2 transition-colors
                        ${isCollapsed ? 'justify-center' : ''}
                        ${
                          isActive
                            ? 'bg-accent text-accent-foreground font-medium'
                            : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                        }`}
                    >
                      <span className="relative flex-shrink-0">
                        <Icon className={`w-[18px] h-[18px] ${isActive ? 'text-foreground' : 'text-muted-foreground group-hover:text-foreground'}`} />
                      </span>
                      <AnimatePresence>
                        {!isCollapsed && (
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
                      {!isCollapsed && item.badge === 'task-count' && badges['task-count'] && (
                        <span className="ml-auto flex-shrink-0 min-w-[20px] h-5 px-1.5 rounded-full bg-primary text-primary-foreground text-[11px] font-semibold flex items-center justify-center">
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
                        {item.label}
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
