import { Sparkles } from 'lucide-react';
import type { RefObject } from 'react';

export function FloatingLauncher({ buttonRef, disabled, onOpen }: {
  disabled: boolean;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onOpen: (trigger: HTMLButtonElement) => void;
}) {
  return <button ref={buttonRef} type="button" disabled={disabled} className="widget-launcher" data-testid="widget-launcher"
    onClick={event => onOpen(event.currentTarget)} aria-haspopup="dialog">
    <Sparkles size={19} aria-hidden /><span>AI 游戏本导购</span>
  </button>;
}
