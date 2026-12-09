'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatTurnResponse, ConditionSummaryVM, UiTaskBadge } from '@/lib/types';
import { AdvisorContext } from './AdvisorTrigger';
import './advisor.css';
import { ChatInputFooter } from './ChatInputFooter';
import { ConditionSummaryBar } from './ConditionSummaryBar';
import { FloatingLauncher } from './FloatingLauncher';
import { MessageTimeline, type TimelineEntry } from './MessageTimeline';
import { WelcomeEmptyState, type GuideGame } from './WelcomeEmptyState';
import { WidgetHeader } from './WidgetHeader';

type Action = { action: 'message'; text: string } | { action: 'load_more' } |
  { action: 'compare'; sku_ids: string[] } | { action: 'retry'; failed_request_id: string };

interface Conversation {
  started: boolean;
  busy: boolean;
  badge: UiTaskBadge;
  entries: TimelineEntry[];
  selected: string[];
  summary: ConditionSummaryVM | null;
  disclaimer: ChatTurnResponse['price_disclaimer'] | null;
}

const emptyConversation = (): Conversation => ({
  started: false, busy: false, badge: 'idle', entries: [], selected: [], summary: null, disclaimer: null,
});

function visibleResult(prev: Conversation, reply: ChatTurnResponse): Conversation {
  const replaceBatch = !reply.preserve_current_batch || Boolean(reply.recommendation_batch);
  const entries = prev.entries.filter(entry => {
    if (entry.kind === 'error' || entry.kind === 'unable') return false;
    if (entry.kind === 'batch') return !replaceBatch;
    if (entry.kind === 'comparison') return !replaceBatch && !reply.comparison_table && !reply.clear_comparison;
    return true;
  });
  const id = reply.request_id;
  if (reply.assistant_text) entries.push({ id: id + '-text', kind: reply.response_kind === 'clarification' ? 'clarification' : 'answer', text: reply.assistant_text });
  if (reply.recommendation_batch) entries.push({ id: id + '-batch', kind: 'batch', value: reply.recommendation_batch });
  if (reply.comparison_table) entries.push({ id: id + '-table', kind: 'comparison', value: reply.comparison_table });
  if (reply.unable_to_recommend) entries.push({ id: id + '-unable', kind: 'unable', value: reply.unable_to_recommend });
  if (reply.execution_error) entries.push({ id: id + '-error', kind: 'error', value: reply.execution_error });
  return { started: true, busy: false, badge: reply.ui_badge, entries, selected: replaceBatch || reply.clear_comparison ? [] : prev.selected,
    summary: reply.condition_summary, disclaimer: reply.price_disclaimer };
}

async function post(path: string, body: unknown, signal?: AbortSignal) {
  return fetch('/api/agent/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
}

export function ShoppingWidget({ children, priceDate, games }: { children: ReactNode; priceDate: string; games: GuideGame[] }) {
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [conversation, setConversation] = useState<Conversation>(emptyConversation);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const sessionId = useRef<string | null>(null);
  const epoch = useRef(1);
  const revision = useRef(0);
  const active = useRef<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const resetting = useRef<Promise<void> | null>(null);

  useEffect(() => {
    setReady(true);
    const release = () => {
      if (!sessionId.current) return;
      const data = JSON.stringify({ session_id: sessionId.current, session_epoch: epoch.current });
      navigator.sendBeacon('/api/agent/reset', new Blob([data], { type: 'application/json' }));
    };
    window.addEventListener('pagehide', release);
    return () => { window.removeEventListener('pagehide', release); };
  }, []);
  const openAdvisor = useCallback((trigger: HTMLButtonElement, prompt?: string) => {
    triggerRef.current = trigger;
    if (prompt) setInput(current => current.trim() ? current : prompt);
    setOpen(true);
  }, []);

  useLayoutEffect(() => {
    if (open) {
      const dialog = dialogRef.current;
      dialog?.showModal();
      // On touch screens, leave the software keyboard closed until the user taps the field.
      if (window.matchMedia('(pointer: fine)').matches) inputRef.current?.focus({ preventScroll: true });
      return () => dialog?.close();
    }
    if (triggerRef.current) {
      const trigger = triggerRef.current.isConnected ? triggerRef.current : launcherRef.current;
      trigger?.focus({ preventScroll: true });
      triggerRef.current = null;
    }
  }, [open]);

  function resetView(newEpoch: number) {
    active.current = null;
    controller.current?.abort();
    controller.current = null;
    epoch.current = newEpoch;
    revision.current = 0;
    setInput('');
    setConversation(emptyConversation());
  }

  function reset() {
    const id = sessionId.current;
    const priorEpoch = epoch.current;
    resetView(priorEpoch + 1);
    if (!id) return;
    // Keep the new input usable while ordering its first turn behind the reset.
    const previousReset = resetting.current;
    resetting.current = (async () => {
      await previousReset;
      if (sessionId.current !== id) return;
      try {
        const response = await post('reset', { session_id: id, session_epoch: priorEpoch });
        if (!response.ok) throw new Error('reset');
      } catch {
        // A lost reset acknowledgement must never reconnect the UI to old facts.
        if (sessionId.current === id && epoch.current === priorEpoch + 1) {
          sessionId.current = crypto.randomUUID();
          epoch.current = 1;
        }
      }
    })();
  }

  async function turn(action: Action) {
    if (active.current) return;
    if (action.action === 'message' && !action.text.trim()) return;
    const requestId = crypto.randomUUID();
    const aborter = new AbortController();
    active.current = requestId;
    controller.current = aborter;
    if (action.action === 'message') setInput('');
    setConversation(prev => {
      const entries = prev.entries.filter(entry => entry.kind !== 'error' && entry.kind !== 'unable');
      if (action.action === 'message') entries.push({ id: requestId + '-user', kind: 'user', text: action.text });
      return { ...prev, started: true, busy: true, badge: 'processing', entries,
        selected: action.action === 'load_more' ? [] : prev.selected,
        disclaimer: prev.disclaimer ?? { visible: true, captured_at: priceDate,
          text: '历史参考价（' + priceDate + ' 采集），仅供参考，实际购买价格以销售平台为准。' } };
    });
    try {
      await resetting.current;
      if (active.current !== requestId) return;
      const id = sessionId.current ??= crypto.randomUUID();
      const startEpoch = epoch.current;
      const response = await post('turn', { ...action, session_id: id, session_epoch: startEpoch,
        request_id: requestId, client_requirement_revision: revision.current }, aborter.signal);
      if (active.current !== requestId) return;
      if (!response.ok) {
        if (response.status === 409) {
          const error = await response.json() as { code?: string };
          if (active.current !== requestId) return;
          if (error.code === 'STALE_EPOCH' || error.code === 'STALE_REVISION') {
            sessionId.current = null;
            resetView(1);
          } else {
            setConversation(prev => ({ ...prev, busy: false, badge: 'idle', entries: [...prev.entries,
              { kind: 'answer', id: requestId, text: '上一条请求仍在处理，请稍后再发送。' }] }));
          }
          return;
        }
        throw new Error('turn');
      }
      const reply: ChatTurnResponse = await response.json();
      if (active.current !== requestId || reply.request_id !== requestId || reply.session_id !== id) return;
      if (reply.response_kind === 'reset_done' && epoch.current === startEpoch && reply.session_epoch === startEpoch + 1) {
        resetView(reply.session_epoch);
        return;
      }
      if (reply.session_epoch !== epoch.current || reply.requirement_revision < revision.current) return;
      revision.current = reply.requirement_revision;
      setConversation(prev => visibleResult(prev, reply));
    } catch {
      if (active.current !== requestId || aborter.signal.aborted) return;
      setConversation(prev => ({ ...prev, busy: false, badge: 'execution_error', entries: [...prev.entries, {
        id: requestId + '-transport', kind: 'error', value: { error_code: 'DATA_ERROR', can_retry: false,
          message: '未收到完整的导购结果，请检查连接后重新发送。', failed_request_id: requestId },
      }] }));
    } finally {
      if (active.current === requestId) {
        active.current = null;
        controller.current = null;
        setConversation(prev => prev.busy ? { ...prev, busy: false, badge: 'idle' } : prev);
      }
    }
  }

  return (
    <AdvisorContext.Provider value={ready ? openAdvisor : null}>
      {children}
      {!open ? <FloatingLauncher buttonRef={launcherRef} disabled={!ready} onOpen={openAdvisor} /> : (
        <dialog
          ref={dialogRef}
          className="widget-panel"
          aria-labelledby="widget-title"
          data-testid="widget-panel"
          onCancel={event => { event.preventDefault(); setOpen(false); }}
          onClick={event => {
            if (event.target !== event.currentTarget) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            if (event.clientX < bounds.left || event.clientX > bounds.right ||
              event.clientY < bounds.top || event.clientY > bounds.bottom) setOpen(false);
          }}
        >
          <WidgetHeader badge={conversation.badge} started={conversation.started} onReset={reset} onCollapse={() => setOpen(false)} />
          <ConditionSummaryBar summary={conversation.summary} />
          {conversation.started ? (
            <MessageTimeline
              entries={conversation.entries}
              busy={conversation.busy}
              selected={conversation.selected}
              onToggle={id => setConversation(prev => ({
                ...prev, selected: prev.selected.includes(id) ? prev.selected.filter(s => s !== id) : [...prev.selected, id],
              }))}
              onCompare={() => void turn({ action: 'compare', sku_ids: conversation.selected })}
              onMore={() => void turn({ action: 'load_more' })}
              onRetry={failed_request_id => void turn({ action: 'retry', failed_request_id })}
            />
          ) : (
            <div className="welcome-area">
              <WelcomeEmptyState games={games} onGame={name => {
                setInput(draft => {
                  if (!draft.trim()) return `我想玩《${name}》，有哪些合适的笔记本？`;
                  if (draft.includes(name)) return draft;
                  const combined = `${draft} 还想玩《${name}》。`;
                  return combined.length <= 1000 ? combined : draft;
                });
                inputRef.current?.focus();
              }} onExample={text => { setInput(text); inputRef.current?.focus(); }} />
            </div>
          )}
          <ChatInputFooter
            inputRef={inputRef} value={input} busy={conversation.busy} disclaimer={conversation.disclaimer}
            onChange={setInput} onSend={() => void turn({ action: 'message', text: input.trim() })}
          />
        </dialog>
      )}
    </AdvisorContext.Provider>
  );
}
