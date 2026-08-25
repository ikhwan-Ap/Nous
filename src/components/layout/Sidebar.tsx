import { NavLink, useLocation } from 'react-router-dom';
import { Moon, Sun } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import {
  RAIL_SECTIONS,
  SHELL_PANE_INSET,
  SHELL_RAIL_WIDTH,
  describeRailSection,
  describeThemeToggle,
  describeWorkspaceRoot,
} from '@/lib/shell-design';

/** The static four-point mark. It never animates (v14 decision 2). */
function NousMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" role="img" aria-label="Nous">
      <path
        d="M12 2c.4 5.2 2.1 7.9 5.3 9.1-3.2 1.2-4.9 3.9-5.3 9.1-.4-5.2-2.1-7.9-5.3-9.1C9.9 9.9 11.6 7.2 12 2Z"
        fill="hsl(var(--primary))"
      />
    </svg>
  );
}

/**
 * The icon rail: sections, the workspace identity they belong to, and the
 * theme toggle that closes the strip. It navigates and switches theme and
 * nothing else — the window is the project, so there is no project switcher.
 */
export function Sidebar() {
  const location = useLocation();
  const activeProject = useAuthStore((s) => s.activeProject);
  const projects = useAuthStore((s) => s.projects);
  const workspace = describeWorkspaceRoot({ activeProject, projects });
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const themeToggle = describeThemeToggle(theme);

  return (
    <TooltipProvider delayDuration={0}>
      <div
        className="flex h-full flex-none flex-col items-center border-r border-border bg-muted/30"
        style={{ width: SHELL_RAIL_WIDTH, paddingBlock: SHELL_PANE_INSET - 4 }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            {/* Names the workspace and performs nothing, so it is a labelled
                region rather than a control. tabIndex keeps the only place
                the project name appears keyboard-reachable. */}
            <div
              tabIndex={0}
              role="group"
              aria-label={workspace.label}
              className="mb-4 flex h-8 w-8 items-center justify-center rounded-[var(--radius)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <NousMark />
            </div>
          </TooltipTrigger>
          <TooltipContent side="right">{workspace.label}</TooltipContent>
        </Tooltip>

        <nav aria-label="Sections" className="flex flex-col items-center gap-1">
          {RAIL_SECTIONS.map((section) => {
            const Icon = section.icon;
            const described = describeRailSection(section, location.pathname);
            return (
              <Tooltip key={section.id}>
                <TooltipTrigger asChild>
                  <NavLink
                    to={section.path}
                    // NavLink emits aria-current="page" from its own match.
                    aria-label={described.label}
                    className={`flex h-8 w-8 items-center justify-center rounded-[var(--radius)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      described.current
                        ? 'bg-accent text-accent-foreground'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    <Icon aria-hidden="true" className="h-[18px] w-[18px]" />
                  </NavLink>
                </TooltipTrigger>
                <TooltipContent side="right">{described.label}</TooltipContent>
              </Tooltip>
            );
          })}
        </nav>

        {/* The rail closes with the theme toggle (approved v15). It names the
            theme it would switch to, so the action is never ambiguous, and it
            drives the persisted store rather than local state. */}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={themeToggle.label}
              className="mt-auto flex h-8 w-8 items-center justify-center rounded-[var(--radius)] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {themeToggle.next === 'dark'
                ? <Moon aria-hidden="true" className="h-[18px] w-[18px]" />
                : <Sun aria-hidden="true" className="h-[18px] w-[18px]" />}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">{themeToggle.label}</TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
}
