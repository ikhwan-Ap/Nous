import { motion } from 'framer-motion';
import { AlertTriangle, Lock } from 'lucide-react';

// Browser control is intentionally unavailable in this build. The stable MVP
// requires a verified controlled session, an explicit target, and scope-limited
// approval from the backend before any page control or digest-only evidence is
// shown. Until that handshake exists, this panel is honest about the gap and
// never reaches stale /api/browser/* endpoints.
export function BrowserView() {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, delay: 0.1 }}
      className="bg-card rounded-xl border border-border overflow-hidden flex flex-col h-full"
    >
      <div className="bg-muted border-b border-border px-3 py-3">
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-muted-foreground" />
          <p className="text-xs font-medium text-foreground">Browser control is not available</p>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto bg-background p-6">
        <div className="rounded-xl border border-border bg-card p-6 text-center space-y-3">
          <Lock className="w-12 h-12 text-muted-foreground/50 mx-auto" />
          <h3 className="text-sm font-semibold text-foreground">Secure browser control is not yet enabled</h3>
          <p className="text-sm text-muted-foreground">
            The stable MVP requires a verified controlled session, an explicit target, and scope-limited approval
            handshake from the backend before any browser control or read-only evidence is shown.
          </p>
          <p className="text-xs text-muted-foreground">
            You can still delegate browser tasks to the backend by prompting in chat; results arrive as
            digested summaries and evidence, not as a live page here.
          </p>
        </div>
      </div>
    </motion.div>
  );
}
