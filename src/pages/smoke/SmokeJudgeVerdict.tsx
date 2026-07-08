// SmokeJudgeVerdict - Judge verdict display

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/shared/StatusBadge';

interface Props {
  judge?: { exists: boolean; data?: any; path?: string } | null;
  judgeVerdict: string | null;
}

export function SmokeJudgeVerdict({ judge, judgeVerdict }: Props) {
  const getVariant = () => {
    if (judgeVerdict === 'PASS') return 'success' as const;
    if (judgeVerdict === 'FAIL') return 'error' as const;
    if (judgeVerdict === 'NEEDS_REVIEW') return 'warning' as const;
    return 'neutral' as const;
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Judge Verdict</CardTitle>
      </CardHeader>
      <CardContent>
        {judge?.exists ? (
          <div className="space-y-2">
            {judgeVerdict ? (
              <>
                <div className="flex items-center gap-2">
                  <StatusBadge status={judgeVerdict} variant={getVariant()} />
                  {judge.data?.confidence != null && (
                    <span className="text-sm text-muted-foreground">
                      confidence {judge.data.confidence}
                    </span>
                  )}
                </div>
                {(judge.data?.summary || judge.data?.reason) && (
                  <p className="text-sm text-muted-foreground">
                    {String(judge.data?.summary || judge.data?.reason).slice(0, 600)}
                  </p>
                )}
              </>
            ) : (
              <pre className="text-xs bg-muted p-3 rounded overflow-auto">
                {JSON.stringify(judge.data, null, 2)}
              </pre>
            )}
            {judge.path && (
              <p className="text-xs text-muted-foreground font-mono">Source: {judge.path}</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            No composer judge artifact found yet.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
