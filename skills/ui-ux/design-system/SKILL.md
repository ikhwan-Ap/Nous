---
name: design-system
description: UI/UX design system rules — component architecture, responsive layout, accessibility (a11y), state management, CSS/styling conventions. Use when building or reviewing frontend/UI code.
applyTo:
  - typescript
  - javascript
  - css
  - html
  - svelte
  - react
risk: low
---

# Design System / UI-UX

## Component Principles

- **One component, one concern.** If a component does two things, split it.
- **Props down, events up.** Never pass callbacks that mutate parent state directly.
- **Presentational vs Container.** Separate how things look from where data comes from.
- **Composition over configuration.** Slot/children patterns beat boolean prop explosion.

## Accessibility (a11y) — Minimum Bar

- [ ] All interactive elements are keyboard-reachable (`tabindex`, `onKeyDown`)
- [ ] `aria-label` or visible label on every icon-only button
- [ ] Color contrast ≥ 4.5:1 (normal text), ≥ 3:1 (large text)
- [ ] Form inputs have associated `<label>` elements
- [ ] Focus indicators visible (never `outline: none` without replacement)
- [ ] Error messages linked to inputs via `aria-describedby`
- [ ] Images have `alt` text (or `alt=""` for decorative)

## Responsive

- Mobile-first breakpoints: 480 / 768 / 1024 / 1280
- Use CSS Grid + `auto-fit`/`auto-fill` before media queries
- Never use fixed widths — `max-width` + `width: 100%` for containers
- Touch targets ≥ 44×44px

## Styling Conventions

- Prefer utility-first (Tailwind) over custom CSS for spacing/typography/color
- Custom CSS only for animations, complex layouts, or component-specific overrides
- No `!important` — if specificity fight, refactor the component tree
- CSS custom properties for theme tokens (colors, spacing, fonts)

## State Management

- UI state (modals, toggles) stays local — no global store
- Server state → React Query / TanStack Query or Svelte stores with cache layer
- Form state → form library (React Hook Form / Svelte forms)
- Avoid prop drilling — use context for deeply shared state (auth, theme)
