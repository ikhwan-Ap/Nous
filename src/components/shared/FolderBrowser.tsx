import { useState, useEffect } from 'react';
import { fetchWithAuth } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Folder, ChevronUp, Loader2 } from 'lucide-react';

interface BrowseDirsResponse {
  current: string;
  parent: string | null;
  entries: string[];
  workspaceRoot: string;
}

interface Props {
  onSelect: (path: string) => void;
  initialPath?: string;
}

export function FolderBrowser({ onSelect, initialPath = '' }: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<BrowseDirsResponse | null>(null);

  const browse = async (path: string) => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchWithAuth<BrowseDirsResponse>(
        `/api/browse-dirs?path=${encodeURIComponent(path)}`
      );
      setData(result);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    browse(initialPath);
  }, []);

  const handleEntryClick = (entry: string) => {
    const newPath = data?.current === '.' ? entry : `${data?.current}/${entry}`;
    browse(newPath);
  };

  const handleUp = () => {
    if (data?.parent !== null) {
      browse(data?.parent || '');
    }
  };

  const handleSelect = () => {
    if (data?.current) {
      onSelect(data.current === '.' ? '' : data.current);
    }
  };

  if (loading && !data) {
    return (
      <div className="flex items-center justify-center p-4">
        <Loader2 className="w-5 h-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="border rounded-lg p-3 space-y-2">
      <div className="flex items-center gap-2 text-sm">
        <Button
          variant="ghost"
          size="sm"
          onClick={handleUp}
          disabled={data?.parent === null || loading}
        >
          <ChevronUp className="w-4 h-4" />
        </Button>
        <span className="font-mono text-xs text-muted-foreground truncate flex-1">
          {data?.workspaceRoot}/{data?.current || '.'}
        </span>
        <Button size="sm" onClick={handleSelect} disabled={loading}>
          Select
        </Button>
      </div>

      {error && (
        <div className="text-xs text-red-500 p-2 bg-red-50 dark:bg-red-950/20 rounded">
          {error}
        </div>
      )}

      <ScrollArea className="h-48">
        <div className="space-y-1">
          {loading ? (
            <div className="flex items-center justify-center p-4">
              <Loader2 className="w-4 h-4 animate-spin" />
            </div>
          ) : data?.entries.length ? (
            data.entries.map((entry) => (
              <button
                key={entry}
                onClick={() => handleEntryClick(entry)}
                className="flex items-center gap-2 w-full text-left px-2 py-1.5 rounded hover:bg-muted text-sm"
              >
                <Folder className="w-4 h-4 text-muted-foreground" />
                {entry}
              </button>
            ))
          ) : (
            <div className="text-xs text-muted-foreground text-center py-4">
              No subdirectories
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
