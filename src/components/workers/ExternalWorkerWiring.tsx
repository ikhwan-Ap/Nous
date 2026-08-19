import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { fetchWithAuth } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';

interface ModelEntry {
  id: string;
  available?: boolean;
  source?: string;
}

interface RoleSnapshot {
  role: string;
  primaryModel?: string;
  parallelModels?: string[];
  discoveredModels?: ModelEntry[];
  configured?: boolean;
}

interface ModelsResponse {
  generatedAt: string;
  snapshots: RoleSnapshot[] | RoleSnapshot;
  allRoles: string[];
}

const ALL_ROLES = ['architect', 'planner', 'reviewer', 'audit', 'qa', 'general', 'executor'];

export function ExternalWorkerWiring() {
  const queryClient = useQueryClient();
  const [selectedRole, setSelectedRole] = useState('architect');
  const [primaryModel, setPrimaryModel] = useState('');
  const [parallelInput, setParallelInput] = useState('');
  const [previewTask, setPreviewTask] = useState('');
  const [previewResult, setPreviewResult] = useState<string | null>(null);

  const modelsQuery = useQuery({
    queryKey: ['external-workers', 'models', 'all'],
    queryFn: () => fetchWithAuth<ModelsResponse>('/api/external-workers/models?roles=all'),
    refetchInterval: 60000,
  });

  const snapshot = Array.isArray(modelsQuery.data?.snapshots)
    ? modelsQuery.data?.snapshots.find((s) => s.role === selectedRole)
    : modelsQuery.data?.snapshots as RoleSnapshot | undefined;

  useEffect(() => {
    if (snapshot) {
      setPrimaryModel(snapshot.primaryModel || '');
      setParallelInput((snapshot.parallelModels || []).join('\n'));
    }
  }, [selectedRole, snapshot?.role]);

  const saveMutation = useMutation({
    mutationFn: (payload: { role: string; primaryModel: string | null; parallelModels: string[] }) =>
      fetchWithAuth('/api/external-workers/wiring-update', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['external-workers', 'models'] });
    },
  });

  const previewMutation = useMutation({
    mutationFn: (payload: { role: string; task: string; tools?: string[]; maxBatches?: number }) =>
      fetchWithAuth('/api/external-workers/preview', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: (data) => setPreviewResult(JSON.stringify(data, null, 2)),
    onError: (err: Error) => setPreviewResult(`Error: ${err.message}`),
  });

  const handleSave = () => {
    const parallel = parallelInput
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    saveMutation.mutate({
      role: selectedRole,
      primaryModel: primaryModel.trim() || null,
      parallelModels: parallel,
    });
  };

  const handlePreview = () => {
    if (!previewTask.trim()) return;
    setPreviewResult(null);
    previewMutation.mutate({ role: selectedRole, task: previewTask.trim() });
  };

  const roles = modelsQuery.data?.allRoles || ALL_ROLES;
  const discovered = snapshot?.discoveredModels || [];

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Role → Model Wiring</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {roles.map((role) => (
              <Button
                key={role}
                size="sm"
                variant={role === selectedRole ? 'default' : 'outline'}
                onClick={() => setSelectedRole(role)}
              >
                {role}
              </Button>
            ))}
          </div>

          {modelsQuery.isLoading && <p className="text-sm text-muted-foreground">Loading model discovery...</p>}
          {modelsQuery.error && <p className="text-sm text-destructive">Failed to load models.</p>}

          {snapshot && (
            <div className="space-y-3">
              <div>
                <Label htmlFor="primaryModel">Primary Model</Label>
                <Input
                  id="primaryModel"
                  value={primaryModel}
                  onChange={(e) => setPrimaryModel(e.target.value)}
                  placeholder="e.g. openai/gpt-4o"
                  className="mt-1"
                />
              </div>

              <div>
                <Label htmlFor="parallelModels">Parallel Pool (one model per line)</Label>
                <Textarea
                  id="parallelModels"
                  value={parallelInput}
                  onChange={(e) => setParallelInput(e.target.value)}
                  placeholder="openai/gpt-4o&#10;anthropic/claude-3.5-sonnet"
                  className="mt-1 min-h-[80px] font-mono text-xs"
                />
              </div>

              <div className="flex items-center gap-3">
                <Button onClick={handleSave} disabled={saveMutation.isPending} size="sm">
                  {saveMutation.isPending ? 'Saving...' : 'Save Wiring'}
                </Button>
                {saveMutation.isSuccess && <Badge variant="default">Saved</Badge>}
                {saveMutation.isError && <Badge variant="destructive">Error</Badge>}
              </div>
            </div>
          )}

          {discovered.length > 0 && (
            <div>
              <Label className="text-xs text-muted-foreground">Discovered Models ({discovered.length})</Label>
              <div className="mt-1 max-h-40 overflow-y-auto rounded border border-border p-2 text-xs font-mono space-y-0.5">
                {discovered.map((m) => (
                  <div key={m.id} className="flex items-center gap-2">
                    <span className={m.available ? 'text-emerald-600' : 'text-muted-foreground'}>
                      {m.available ? '●' : '○'}
                    </span>
                    <span>{m.id}</span>
                    {m.source && <span className="text-muted-foreground">({m.source})</span>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Batch Preview (read-only)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <Label htmlFor="previewTask">Task description</Label>
            <Textarea
              id="previewTask"
              value={previewTask}
              onChange={(e) => setPreviewTask(e.target.value)}
              placeholder="Describe the task for this role..."
              className="mt-1 min-h-[60px]"
            />
          </div>
          <Button onClick={handlePreview} disabled={previewMutation.isPending || !previewTask.trim()} size="sm">
            {previewMutation.isPending ? 'Previewing...' : 'Preview Batches'}
          </Button>
          {previewResult && (
            <pre className="text-xs bg-muted p-3 rounded overflow-auto max-h-64">{previewResult}</pre>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
