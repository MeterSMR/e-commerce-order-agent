import { CircleAlert, RotateCcw } from 'lucide-react';
import type { ExecutionErrorVM } from '@/lib/types';

export function ExecutionErrorCard({ detail, busy, onRetry }: { detail: ExecutionErrorVM; busy: boolean; onRetry: () => void }) {
  return <section className="notice-card error" data-testid="execution-error-card" role="alert"><CircleAlert size={19} aria-hidden /><div>
    <h3>本次处理未完成</h3><p>{detail.message}</p>
    {detail.can_retry ? <button type="button" data-testid="error-retry-btn" className="secondary-btn" disabled={busy} onClick={onRetry}><RotateCcw size={14} aria-hidden />重试</button> : <small>可重新发送需求。</small>}
  </div></section>;
}
