import { ArrowUp } from 'lucide-react';
import type { RefObject } from 'react';
import type { ChatTurnResponse } from '@/lib/types';

export function ChatInputFooter({ inputRef, value, busy, disclaimer, onChange, onSend }: {
  inputRef: RefObject<HTMLTextAreaElement | null>; value: string; busy: boolean;
  disclaimer: ChatTurnResponse['price_disclaimer'] | null;
  onChange: (text: string) => void; onSend: () => void;
}) {
  return <footer className="chat-footer">
    <form onSubmit={event => { event.preventDefault(); onSend(); }} className="composer">
      <textarea data-testid="chat-input" ref={inputRef} rows={1} maxLength={1000} value={value} disabled={busy}
        aria-label="输入选购需求" placeholder={disclaimer ? "追问机型，或调整预算和游戏…" : "输入预算、游戏或配置要求…"}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.preventDefault(); onSend();
          }
        }} />
      <button type="submit" className="send-btn" data-testid="chat-send-btn" disabled={busy || !value.trim()} aria-label="发送"><ArrowUp size={19} aria-hidden />发送</button>
    </form>
    {disclaimer?.visible && <p className="disclaimer" data-testid="price-disclaimer">{disclaimer.text}</p>}
  </footer>;
}
