import { BrandMark } from '../../components/BrandMark.tsx';
import { brand } from '../../lib/workspace.ts';
import { Button } from '../../components/ui.tsx';

export function ShellLoading({ error, onRetry }: { error?: string; onRetry?: () => void }) {
  return (
    <div className="shell-loading" role={error ? 'alert' : 'status'}>
      <BrandMark brand={brand()} size={52} className={error ? '' : 'shell-loading-mark'} />
      <p>{error ?? 'Opening your workspace…'}</p>
      {error && onRetry && (
        <Button variant="secondary" icon="refresh" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}
