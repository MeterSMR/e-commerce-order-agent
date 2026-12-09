import { CircleAlert, RotateCcw } from 'lucide-react';
import type { ExecutionErrorVM } from '@/lib/types';

const titles: Record<ExecutionErrorVM['error_code'], string> = {
  MODEL_ERROR: '导购暂时无法回答',
  TIMEOUT: '核对用时较长',
  DATA_ERROR: '未能取得完整结果',
  GATE_EXHAUSTED: '暂时无法完成核验',
};

export function ExecutionErrorCard({ detail, busy, onRetry }: { detail: ExecutionErrorVM; busy: boolean; onRetry: () => void }) {
  return <section className="notice-card error" data-testid="execution-error-card" role="alert"><CircleAlert size={19} aria-hidden /><div>
    <h3>{titles[detail.error_code]}</h3><p>{detail.message}</p>
    {detail.can_retry ? <button type="button" data-testid="error-retry-btn" className="secondary-btn" disabled={busy} onClick={onRetry}><RotateCcw size={14} aria-hidden />重试这次请求</button> : <small>可重新发送需求。</small>}
  </div></section>;
}
