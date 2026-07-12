import { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronLeft, ChevronRight, ChevronDown, Sparkles } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useLayoutStore } from '@/stores/layoutStore';
import { navGroups } from '@/config';
import { fetchWithAuth } from '@/lib/api';

function useNavBadges() {
  const taskQuery = useQuery({
    queryKey: ['nav-task-count'],
    queryFn: () => fetchWithAuth<{ tasks: { status: string }[]; count: number }>('/api/browser-tasks?limit=50'),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    retry: 1,
  });
  const browserQuery = useQuery({
    queryKey: ['nav-browser-status'],
    queryFn: () => fetchWithAuth<{ ok: true; connected: boolean }>('/api/browser/status'),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    retry: 1,
  });

  // ponytail: use server count if backend returns filtered count; for now filter client-side
  const pendingCount = (taskQuery.data?.tasks ?? []).filter(
    (t) => t.status === 'pending' || t.status === 'in_progress' || t.status === 'blocked' || t.status === 'problem',
  ).length;

  return {
    'task-count': pendingCount > 0 ? pendingCount : null,
    'browser-status': browserQuery.isError ? 'error' : browserQuery.data?.connected ? 'connected' : 'disconnected',
  } as const;
}

export function Sidebar() {
  const location = useLocation();
  const isCollapsed = useLayoutStore((s) => s.isCollapsed);
  const isMobileOpen = useLayoutStore((s) => s.isMobileOpen);
  const toggleCollapsed = useLayoutStore((s) => s.toggleCollapsed);
  const setMobileOpen = useLayoutStore((s) => s.setMobileOpen);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const badges = useNavBadges();

  useEffect(() => {
    setMobileOpen(false);
  }, [location, setMobileOpen]);

  const sidebarVariants = {
    expanded: { width: 260 },
    collapsed: { width: 72 },
  };

  const navItemVariants = {
    expanded: { opacity: 1, x: 0 },
    collapsed: { opacity: 0, x: -10 },
  };

  return (
    <>
      <AnimatePresence>
        {isMobileOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40 lg:hidden"
            onClick={() => setMobileOpen(false)}
          />
        )}
      </AnimatePresence>

      <TooltipProvider delayDuration={0}>
        <motion.aside
          variants={sidebarVariants}
          animate={isCollapsed ? 'collapsed' : 'expanded'}
          transition={{ duration: 0.3, ease: [0.25, 0.46, 0.45, 0.94] }}
          className={`fixed left-0 top-0 h-screen bg-card border-r border-border z-50 flex flex-col shadow-sm
            ${isMobileOpen ? 'translate-x-0' : '-translate-x-full'} lg:translate-x-0`}
          style={{ width: isCollapsed ? 72 : 260 }}
        >
          <div className="flex items-center h-16 px-4 border-b border-border">
            <motion.div className="flex items-center gap-3 min-w-0" layout>
              <div className="w-9 h-9 rounded-xl bg-primary flex items-center justify-center shadow-sm flex-shrink-0">
                <Sparkles className="w-5 h-5 text-white" />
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
                      Hermes
                    </h1>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>

            <Button
              variant="ghost"
              size="icon"
              className="ml-auto hidden lg:flex w-7 h-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent"
              onClick={toggleCollapsed}
              aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
            </Button>
          </div>

          <nav className="flex-1 px-3 space-y-1 overflow-y-auto scrollbar-thin">
            {navGroups.map((group) => {
              const groupOpen = !group.advanced || advancedOpen || isCollapsed;
              return (
              <div key={group.id} className="mt-4 first:mt-0">
                <button
                  type="button"
                  onClick={() => group.advanced && setAdvancedOpen((open) => !open)}
                  className={`mb-2 flex w-full items-center gap-2 ${isCollapsed ? 'justify-center' : 'px-2'} ${group.advanced ? 'cursor-pointer' : 'cursor-default'}`}
                  aria-expanded={group.advanced ? advancedOpen : undefined}
                >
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
                </button>

                {groupOpen && group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = item.path === '/' ? location.pathname === '/' : location.pathname === item.path || location.pathname.startsWith(item.path + '/');

                  const linkContent = (
                    <NavLink
                      to={item.path}
                      className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group relative
                        ${isCollapsed ? 'justify-center' : ''}
                        ${
                          isActive
                            ? 'bg-accent text-accent-foreground font-medium'
                            : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                        }`}
                    >
                      <span className="relative flex-shrink-0">
                        <Icon className={`w-[18px] h-[18px] ${isActive ? 'text-foreground' : 'text-muted-foreground group-hover:text-foreground'}`} />
                        {item.badge === 'browser-status' && badges['browser-status'] === 'connected' && (
                          <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-card" aria-label="Browser connected" />
                        )}
                        {item.badge === 'browser-status' && badges['browser-status'] === 'error' && (
                          <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-card" aria-label="Browser status unknown" />
                        )}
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
    </>
  );
}
