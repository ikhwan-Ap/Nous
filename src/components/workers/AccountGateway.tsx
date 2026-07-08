import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { fetchWithAuth } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';

interface ProviderKey {
  id: string;
  name: string;
  apiKeyPreview: string;
  isActive: number;
  priority: number;
  lastUsedAt?: string;
  errorCode?: number;
  lastError?: string;
  testStatus?: string;
}

interface ProviderGroup {
  nodeId: string;
  nodeName: string;
  baseUrl: string;
  prefix: string;
  defaultModel?: string;
  keys: ProviderKey[];
  totalKeys: number;
  activeKeys: number;
}

interface ProvidersResponse {
  groups: ProviderGroup[];
  totalProviders: number;
  totalKeys: number;
  activeKeys: number;
  inactiveKeys: number;
  dbPath: string;
  online: boolean;
}

export function AccountGateway() {
  const queryClient = useQueryClient();
  const [bulkText, setBulkText] = useState('');
  const [testModel, setTestModel] = useState('');
  const [testKeyId, setTestKeyId] = useState('');
  const [resultMsg, setResultMsg] = useState<string | null>(null);

  const providersQuery = useQuery({
    queryKey: ['9router', 'providers'],
    queryFn: () => fetchWithAuth<ProvidersResponse>('/api/9router/providers'),
    refetchInterval: 30000,
  });

  const toggleMutation = useMutation({
    mutationFn: (payload: { id: string; isActive: boolean }) =>
      fetchWithAuth('/api/9router/providers/toggle', {
        method: 'POST',
        body: JSON.stringify({ id: payload.id, isActive: payload.isActive }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['9router', 'providers'] }),
  });

  const testMutation = useMutation({
    mutationFn: (payload: { id: string; model: string }) =>
      fetchWithAuth('/api/9router/providers/test-connection', {
        method: 'POST',
        body: JSON.stringify({ id: payload.id, model: payload.model }),
      }),
    onSuccess: (data) => setResultMsg(JSON.stringify(data, null, 2)),
    onError: (err: Error) => setResultMsg(`Error: ${err.message}`),
  });

  const bulkMutation = useMutation({
    mutationFn: (entries: Array<{ name: string; apiKey: string; baseUrl: string; prefix: string; defaultModel: string }>) =>
      fetchWithAuth('/api/9router/providers/bulk-add', {
        method: 'POST',
        body: JSON.stringify({ entries, autoFetchModels: true }),
      }),
    onSuccess: (data) => {
      setResultMsg(JSON.stringify(data, null, 2));
      setBulkText('');
      queryClient.invalidateQueries({ queryKey: ['9router', 'providers'] });
    },
    onError: (err: Error) => setResultMsg(`Error: ${err.message}`),
  });

  const handleBulkAdd = () => {
    const lines = bulkText.trim().split('\n').filter(Boolean);
    const entries = lines.map((line) => {
      const [name, apiKey, baseUrl, prefix, defaultModel] = line.split(',').map((s) => s.trim());
      return { name: name || '', apiKey, baseUrl, prefix: prefix || '', defaultModel };
    }).filter((e) => e.apiKey && e.baseUrl && e.defaultModel);
    if (!entries.length) return;
    bulkMutation.mutate(entries);
  };

  const groups = providersQuery.data?.groups || [];

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">
            Provider Keys
            {providersQuery.data && (
              <span className="ml-2 text-xs text-muted-foreground">
                {providersQuery.data.totalKeys} keys ({providersQuery.data.activeKeys} active)
              </span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {!providersQuery.data?.online && (
            <p className="text-sm text-amber-600 mb-3">9Router offline — data may be stale.</p>
          )}
          {groups.length === 0 && !providersQuery.isLoading && (
            <p className="text-sm text-muted-foreground">No providers configured.</p>
          )}
          <div className="space-y-4">
            {groups.map((group) => (
              <div key={group.nodeId} className="rounded-lg border border-border p-3">
                <div className="flex items-center gap-2 mb-2">
                  <span className="font-medium text-sm">{group.nodeName}</span>
                  <Badge variant="outline">{group.prefix}</Badge>
                  <span className="text-xs text-muted-foreground">{group.baseUrl}</span>
                  {group.defaultModel && (
                    <Badge variant="secondary">{group.defaultModel}</Badge>
                  )}
                </div>
                <div className="space-y-1">
                  {group.keys.map((key) => (
                    <div key={key.id} className="flex items-center gap-2 text-xs">
                      <span className={key.isActive ? 'text-emerald-600' : 'text-muted-foreground'}>
                        {key.isActive ? '●' : '○'}
                      </span>
                      <span className="font-mono">{key.name}</span>
                      <span className="text-muted-foreground">{key.apiKeyPreview}</span>
                      {key.testStatus && <Badge variant="outline">{key.testStatus}</Badge>}
                      {key.errorCode && <Badge variant="destructive">err {key.errorCode}</Badge>}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-xs"
                        onClick={() => toggleMutation.mutate({ id: key.id, isActive: !key.isActive })}
                      >
                        {key.isActive ? 'Disable' : 'Enable'}
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Test Connection</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex gap-2 items-end">
            <div className="flex-1">
              <Label htmlFor="testKeyId">Provider Key ID</Label>
              <Input
                id="testKeyId"
                value={testKeyId}
                onChange={(e) => setTestKeyId(e.target.value)}
                placeholder="key UUID"
                className="mt-1"
              />
            </div>
            <div className="flex-1">
              <Label htmlFor="testModel">Model</Label>
              <Input
                id="testModel"
                value={testModel}
                onChange={(e) => setTestModel(e.target.value)}
                placeholder="openai/gpt-4o"
                className="mt-1"
              />
            </div>
            <Button
              onClick={() => testMutation.mutate({ id: testKeyId, model: testModel })}
              disabled={testMutation.isPending || !testKeyId || !testModel}
              size="sm"
            >
              {testMutation.isPending ? 'Testing...' : 'Test'}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Bulk Add Providers</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            One per line: <code>name,apiKey,baseUrl,prefix,defaultModel</code>
          </p>
          <Textarea
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder="my-key,sk-xxx,https://api.openai.com,,gpt-4o"
            className="min-h-[80px] font-mono text-xs"
          />
          <Button onClick={handleBulkAdd} disabled={bulkMutation.isPending || !bulkText.trim()} size="sm">
            {bulkMutation.isPending ? 'Adding...' : 'Add'}
          </Button>
        </CardContent>
      </Card>

      {resultMsg && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Result</CardTitle>
          </CardHeader>
          <CardContent>
            <pre className="text-xs bg-muted p-3 rounded overflow-auto max-h-64">{resultMsg}</pre>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
