// ImportProjectCard - Import project from path with folder browser

import { useState } from 'react';
import { fetchWithAuth } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { switchProjectWithConfirm } from '@/lib/lifecycle';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Eye, Upload, CheckCircle, FolderOpen } from 'lucide-react';
import { FolderBrowser } from '@/components/shared/FolderBrowser';

interface Props {
  onImportSuccess: (slug: string) => void | Promise<void>;
  projectsRoot?: string;
}

export function ImportProjectCard({ onImportSuccess, projectsRoot = '' }: Props) {
  const setActiveProject = useAuthStore((s) => s.setActiveProject);
  const [importSlug, setImportSlug] = useState('');
  const [importPath, setImportPath] = useState('');
  const [importName, setImportName] = useState('');
  const [previewData, setPreviewData] = useState<any>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [importLoading, setImportLoading] = useState(false);
  const [importSuccess, setImportSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showBrowser, setShowBrowser] = useState(false);

  const previewImport = async () => {
    if (!importPath) return;
    setPreviewLoading(true);
    setPreviewData(null);
    setError(null);
    try {
      const result = await fetchWithAuth<any>('/api/projects/preview-path', {
        method: 'POST',
        body: JSON.stringify({ path: importPath, slug: importSlug || undefined, name: importName || undefined }),
      });
      setPreviewData(result);
      if (result.slug && !importSlug) setImportSlug(result.slug);
      if (result.name && !importName) setImportName(result.name);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setPreviewLoading(false);
    }
  };

  const importProjectPath = async () => {
    if (!importPath) return;
    setImportLoading(true);
    setImportSuccess(false);
    setError(null);
    try {
      const result = await fetchWithAuth<{ slug?: string }>('/api/projects/import-path', {
        method: 'POST',
        body: JSON.stringify({ path: importPath, slug: importSlug || undefined, name: importName || undefined }),
      });
      const slug = result.slug || importSlug;
      if (slug) {
        const confirmed = await switchProjectWithConfirm(slug, (url, body) =>
          fetchWithAuth<unknown>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
        if (confirmed.ok) setActiveProject(confirmed.slug);
      }
      window.dispatchEvent(new CustomEvent('nous:projects-changed', { detail: { slug } }));
      setImportSuccess(true);
      setImportSlug('');
      setImportPath('');
      setImportName('');
      setPreviewData(null);
      await onImportSuccess(slug);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setImportLoading(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Import Project from Path</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-xs text-muted-foreground">
          Relative paths resolve from <span className="font-mono">{projectsRoot || 'projects root'}</span>. Absolute paths may point to any readable external source root.
        </p>

        <div>
          <label className="text-sm mb-1 block">Project Path</label>
          <div className="flex gap-2">
            <Input
              type="text"
              value={importPath}
              onChange={(e) => setImportPath(e.target.value)}
              placeholder="e.g. sample-project or D:/path/to/project"
              className="flex-1"
            />
            <Button variant="outline" size="icon" onClick={() => setShowBrowser(!showBrowser)} title="Browse folders">
              <FolderOpen className="w-4 h-4" />
            </Button>
          </div>
        </div>

        {showBrowser && (
          <FolderBrowser
            initialPath={importPath}
            onSelect={async (path) => {
              setImportPath(path);
              setShowBrowser(false);
              if (!path) return;
              setError(null);
              try {
                const result = await fetchWithAuth<any>('/api/projects/preview-path', {
                  method: 'POST',
                  body: JSON.stringify({ path }),
                });
                if (result.slug) setImportSlug(result.slug);
                if (result.name) setImportName(result.name);
                setPreviewData(result);
              } catch (e: any) {
                setPreviewData(null);
                setError(`Folder preview failed: ${e?.message ?? 'unknown error'}`);
              }
            }}
          />
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="text-sm mb-1 block">
              Slug <span className="text-xs text-muted-foreground">(auto-detected)</span>
            </label>
            <Input
              type="text"
              value={importSlug}
              onChange={(e) => setImportSlug(e.target.value)}
              placeholder="my-project"
            />
          </div>
          <div>
            <label className="text-sm mb-1 block">
              Name <span className="text-xs text-muted-foreground">(auto-detected)</span>
            </label>
            <Input
              type="text"
              value={importName}
              onChange={(e) => setImportName(e.target.value)}
              placeholder="My Project"
            />
          </div>
        </div>

        <div className="flex gap-2">
          <Button variant="outline" onClick={previewImport} disabled={!importPath || previewLoading}>
            {previewLoading ? 'Loading...' : <><Eye className="w-4 h-4 mr-1" /> Preview</>}
          </Button>
          <Button onClick={importProjectPath} disabled={!importPath || importLoading}>
            {importLoading ? 'Importing...' : <><Upload className="w-4 h-4 mr-1" /> Import</>}
          </Button>
        </div>

        {importSuccess && (
          <div className="flex items-center gap-2 p-3 bg-green-50 dark:bg-green-950/20 border border-green-200 rounded">
            <CheckCircle className="w-5 h-5 text-green-600" />
            <span className="text-sm">Project imported successfully!</span>
          </div>
        )}

        {error && (
          <div className="p-3 bg-red-50 dark:bg-red-950/20 border border-red-200 rounded text-sm text-red-600">
            {error}
          </div>
        )}

        {previewData && (
          <div className="p-3 bg-muted rounded-lg">
            <h3 className="font-semibold text-sm mb-2">Preview</h3>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div><span className="text-muted-foreground">Slug:</span> <span className="font-mono">{previewData.slug}</span></div>
              <div><span className="text-muted-foreground">Name:</span> {previewData.name}</div>
              <div><span className="text-muted-foreground">Stack:</span> <span className="px-2 py-0.5 bg-background rounded text-xs">{previewData.stack?.stack || 'unknown'}</span></div>
              <div><span className="text-muted-foreground">Root:</span> <span className="font-mono text-xs">{previewData.root}</span></div>
            </div>
            {previewData.stack?.languages?.length > 0 && (
              <div className="mt-2">
                <span className="text-muted-foreground text-xs">Languages: </span>
                {previewData.stack.languages.map((lang: string) => (
                  <span key={lang} className="inline-block px-2 py-0.5 bg-background rounded text-xs mr-1">{lang}</span>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
