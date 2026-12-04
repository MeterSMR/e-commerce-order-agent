import { Sparkles } from 'lucide-react';

export function FloatingLauncher({ onOpen }: { onOpen: () => void }) {
  return <button type="button" className="widget-launcher" data-testid="widget-launcher" onClick={onOpen} aria-haspopup="dialog"><Sparkles size={19} aria-hidden />AI 游戏本导购</button>;
}
