// SmokeChecklist - Smoke test checklist with sections, groups, notes, signoff
// Chunk 1: Imports, state, functions, controls, start of sections

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { fetchWithAuth } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { SmokeChecklistV2, SmokeSection } from '@/types';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ChevronDown } from 'lucide-react';

interface Props {
  checklist?: SmokeChecklistV2;
  totalItems: number;
  checkedItems: number;
}

export function SmokeChecklist({ checklist, totalItems, checkedItems }: Props) {
  const activeProject = useAuthStore((s) => s.activeProject);
  const queryClient = useQueryClient();
  const sections = checklist?.sections ?? [];

  const [filter, setFilter] = useState<'all' | 'pending' | 'done'>('all');
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set());
  const [editingNotes, setEditingNotes] = useState<Set<string>>(new Set());
  const [notesDrafts, setNotesDrafts] = useState<Record<string, { result: string; screenshot: string }>>({});
  const [signoffDrafts, setSignoffDrafts] = useState<Record<string, Record<string, string>>>({});

  const filteredSections =
    filter === 'all'
      ? sections
      : sections
          .map((s) => ({
            ...s,
            groups: s.groups
              .map((g) => ({
                ...g,
                items: g.items.filter((item) => (filter === 'done' ? item.checked : !item.checked)),
              }))
              .filter((g) => g.items.length > 0),
          }))
          .filter((s) => s.groups.length > 0);

  const toggleMutation = useMutation({
    mutationFn: async (params: { sectionId: string; groupLabel: string; itemIndex: number; checked: boolean }) =>
      fetchWithAuth<SmokeChecklistV2>('/api/smoke/checklist/toggle', {
        method: 'POST',
        body: JSON.stringify({
          projectSlug: activeProject,
          ...params,
        }),
      }),
    onSuccess: (data) => queryClient.setQueryData(['smoke-checklist-v2', activeProject], data),
  });

  const notesMutation = useMutation({
    mutationFn: async (params: { sectionId: string; result?: string; screenshot?: string }) =>
      fetchWithAuth<SmokeChecklistV2>('/api/smoke/checklist/notes', {
        method: 'POST',
        body: JSON.stringify({ projectSlug: activeProject, ...params }),
      }),
    onSuccess: (data) => queryClient.setQueryData(['smoke-checklist-v2', activeProject], data),
  });

  const signoffMutation = useMutation({
    mutationFn: async (params: { sectionId: string; signoff: Record<string, string> }) =>
      fetchWithAuth<SmokeChecklistV2>('/api/smoke/checklist/signoff', {
        method: 'POST',
        body: JSON.stringify({ projectSlug: activeProject, sectionId: params.sectionId, ...params.signoff }),
      }),
    onSuccess: (data) => queryClient.setQueryData(['smoke-checklist-v2', activeProject], data),
  });

  const toggleSection = (id: string) => {
    setExpandedSections((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const sectionProgress = (section: SmokeSection) => {
    let checked = 0, total = 0;
    for (const g of section.groups) {
      if (g.label === 'PM sign-off') continue;
      total += g.items.length;
      checked += g.items.filter((i) => i.checked).length;
    }
    return { checked, total };
  };

  const getSectionIcon = (id: string) => {
    if (id === 'env') return '⚙️';
    if (id === 'final') return '✅';
    return '🧪';
  };

  const getGroupIcon = (label: string) => {
    if (label === 'Steps') return '📋';
    if (label === 'PASS') return '✅';
    if (label.includes('Safe')) return '🛡️';
    if (label.includes('Optional')) return '⚠️';
    if (label.includes('Observe')) return '👀';
    if (label.includes('Light')) return '💡';
    if (label.includes('Full')) return '🔍';
    return '📝';
  };

  return (
    <>
      {/* Checklist Controls */}
      <Card>
        <CardContent className="pt-6 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold text-sm">Smoke Checklist</h2>
            <div className="flex-1"></div>

            {/* Filter buttons */}
            <div className="inline-flex rounded-md shadow-sm">
              <Button
                size="sm"
                variant={filter === 'all' ? 'default' : 'outline'}
                onClick={() => setFilter('all')}
                className="rounded-r-none"
              >
                All
              </Button>
              <Button
                size="sm"
                variant={filter === 'pending' ? 'default' : 'outline'}
                onClick={() => setFilter('pending')}
                className="rounded-none border-l-0"
              >
                Pending
              </Button>
              <Button
                size="sm"
                variant={filter === 'done' ? 'default' : 'outline'}
                onClick={() => setFilter('done')}
                className="rounded-l-none border-l-0"
              >
                Done
              </Button>
            </div>

            {/* Expand/Collapse */}
            <Button size="sm" variant="ghost" onClick={() => setExpandedSections(new Set(sections.map((s) => s.id)))}>
              Expand All
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setExpandedSections(new Set())}>
              Collapse All
            </Button>
          </div>

          {/* Global progress bar */}
          {totalItems > 0 && (
            <div className="mt-2">
              <div className="flex justify-between text-xs mb-1">
                <span>{checkedItems} / {totalItems} items</span>
                <span>{Math.round((checkedItems / totalItems) * 100)}%</span>
              </div>
              <div className="w-full bg-muted rounded-full h-2">
                <div
                  className="bg-green-500 h-2 rounded-full transition-all"
                  style={{ width: `${(checkedItems / totalItems) * 100}%` }}
                />
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Sections */}
      {filteredSections.length === 0 ? (
        <Card>
          <CardContent className="pt-6 text-center text-sm text-muted-foreground">
            {filter === 'done' ? 'No completed items yet.' : filter === 'pending' ? 'All items are done!' : 'No checklist items found.'}
          </CardContent>
        </Card>
      ) : (
        filteredSections.map((section) => {
          const progress = sectionProgress(section);
          const isExpanded = expandedSections.has(section.id);
          const pct = progress.total > 0 ? Math.round((progress.checked / progress.total) * 100) : 0;

          return (
            <Card key={section.id}>
              {/* Section Header (clickable) */}
              <button
                className="w-full p-4 cursor-pointer hover:bg-muted/50 transition-colors"
                onClick={() => toggleSection(section.id)}
              >
                <div className="flex items-center gap-3">
                  <span className="text-lg">{getSectionIcon(section.id)}</span>
                  <div className="flex-1 text-left">
                    <h3 className="font-semibold text-sm">{section.title}</h3>
                    {section.goal && <p className="text-xs text-muted-foreground mt-0.5">{section.goal}</p>}
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <span className={`text-sm font-mono ${pct === 100 ? 'text-green-600' : ''}`}>
                        {progress.checked}/{progress.total}
                      </span>
                      {progress.total > 0 && (
                        <div className="w-20 mt-1">
                          <div className="w-full bg-muted rounded-full h-1.5">
                            <div
                              className={`h-1.5 rounded-full transition-all ${pct === 100 ? 'bg-emerald-500' : 'bg-primary'}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                    <ChevronDown
                      className={`w-4 h-4 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                    />
                  </div>
                </div>
              </button>

              {/* Section Body (expandable) */}
              {isExpanded && (
                <CardContent className="px-4 pb-4 space-y-3">
                  {section.groups.map((group, gidx) =>
                    group.label === 'PM sign-off' ? (
                      <div key={gidx} className="border border-primary/30 rounded-lg p-3 bg-primary/10">
                        <h4 className="text-sm font-semibold text-primary mb-2">PM Sign-off</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <div>
                            <label className="text-xs mb-1 block">Date</label>
                            <input
                              type="date"
                              className="w-full border rounded px-2 py-1 text-sm"
                              value={signoffDrafts[section.id]?.date ?? section.signoff?.date ?? ''}
                              onChange={(e) => {
                                setSignoffDrafts((prev) => ({ ...prev, [section.id]: { ...prev[section.id], date: e.target.value } }));
                                signoffMutation.mutate({ sectionId: section.id, signoff: { date: e.target.value } });
                              }}
                            />
                          </div>
                          <div>
                            <label className="text-xs mb-1 block">Tester</label>
                            <input
                              type="text"
                              placeholder="Name"
                              className="w-full border rounded px-2 py-1 text-sm"
                              value={signoffDrafts[section.id]?.tester ?? section.signoff?.tester ?? ''}
                              onChange={(e) => {
                                setSignoffDrafts((prev) => ({ ...prev, [section.id]: { ...prev[section.id], tester: e.target.value } }));
                                signoffMutation.mutate({ sectionId: section.id, signoff: { tester: e.target.value } });
                              }}
                            />
                          </div>
                          <div>
                            <label className="text-xs mb-1 block">Verdict</label>
                            <select
                              className="w-full border rounded px-2 py-1 text-sm"
                              value={signoffDrafts[section.id]?.verdict ?? section.signoff?.verdict ?? ''}
                              onChange={(e) => {
                                setSignoffDrafts((prev) => ({ ...prev, [section.id]: { ...prev[section.id], verdict: e.target.value } }));
                                signoffMutation.mutate({ sectionId: section.id, signoff: { verdict: e.target.value } });
                              }}
                            >
                              <option value="">-</option>
                              <option value="PASS">PASS</option>
                              <option value="NEEDS_FIX">NEEDS_FIX</option>
                              <option value="BLOCKED">BLOCKED</option>
                            </select>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div key={gidx}>
                        <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5 flex items-center gap-1">
                          <span>{getGroupIcon(group.label)}</span>
                          <span>{group.label}</span>
                          <span className="ml-1 px-1 py-0.5 bg-muted rounded text-xs">
                            {group.items.filter((i) => i.checked).length}/{group.items.length}
                          </span>
                        </h4>
                        <div className="space-y-1">
                          {group.items.map((item, idx) => (
                            <label
                              key={idx}
                              className="flex items-start gap-2 p-2 border rounded-lg bg-muted/30 hover:bg-muted/60 transition-colors cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                className="mt-0.5"
                                checked={item.checked}
                                onChange={() =>
                                  toggleMutation.mutate({
                                    sectionId: section.id,
                                    groupLabel: group.label,
                                    itemIndex: idx,
                                    checked: !item.checked,
                                  })
                                }
                                disabled={toggleMutation.isPending}
                              />
                              <span className={`text-sm ${item.checked ? 'line-through text-muted-foreground' : ''}`}>
                                {item.label}
                              </span>
                            </label>
                          ))}
                        </div>
                      </div>
                    )
                  )}

                  {/* Notes Section */}
                  <div className="border-t pt-3">
                    {editingNotes.has(section.id) ? (
                      <div className="space-y-2">
                        <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Notes</h4>
                        <div>
                          <label className="text-xs mb-1 block">Result</label>
                          <textarea
                            className="w-full border rounded px-2 py-1 text-sm"
                            placeholder="Test result..."
                            rows={3}
                            value={notesDrafts[section.id]?.result ?? ''}
                            onChange={(e) =>
                              setNotesDrafts((prev) => ({
                                ...prev,
                                [section.id]: { ...prev[section.id], result: e.target.value, screenshot: prev[section.id]?.screenshot ?? '' },
                              }))
                            }
                          />
                        </div>
                        <div>
                          <label className="text-xs mb-1 block">Screenshot / Log</label>
                          <textarea
                            className="w-full border rounded px-2 py-1 text-sm"
                            placeholder="Screenshot path or log note..."
                            rows={2}
                            value={notesDrafts[section.id]?.screenshot ?? ''}
                            onChange={(e) =>
                              setNotesDrafts((prev) => ({
                                ...prev,
                                [section.id]: { ...prev[section.id], result: prev[section.id]?.result ?? '', screenshot: e.target.value },
                              }))
                            }
                          />
                        </div>
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            onClick={() => {
                              const draft = notesDrafts[section.id];
                              if (draft) notesMutation.mutate({ sectionId: section.id, ...draft });
                              setEditingNotes((prev) => {
                                const next = new Set(prev);
                                next.delete(section.id);
                                return next;
                              });
                            }}
                            disabled={notesMutation.isPending}
                          >
                            Save
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setEditingNotes((prev) => {
                                const next = new Set(prev);
                                next.delete(section.id);
                                return next;
                              })
                            }
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-start justify-between">
                        <div className="text-xs text-muted-foreground space-y-0.5">
                          {section.notes?.result && <p><span className="font-semibold">Result:</span> {section.notes.result}</p>}
                          {section.notes?.screenshot && <p><span className="font-semibold">Screenshot:</span> {section.notes.screenshot}</p>}
                          {!section.notes?.result && !section.notes?.screenshot && <p className="italic">No notes yet</p>}
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setEditingNotes((prev) => new Set([...prev, section.id]));
                            setNotesDrafts((prev) => ({
                              ...prev,
                              [section.id]: {
                                result: section.notes?.result || '',
                                screenshot: section.notes?.screenshot || '',
                              },
                            }));
                          }}
                        >
                          Edit Notes
                        </Button>
                      </div>
                    )}
                  </div>
                </CardContent>
              )}
            </Card>
          );
        })
      )}
    </>
  );
}
