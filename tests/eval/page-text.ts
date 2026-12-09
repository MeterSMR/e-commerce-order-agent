import * as React from 'react';
import { loadGameRules } from '../../src/lib/data-loader';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatInputFooter } from '../../src/components/ChatInputFooter';
import { ConditionSummaryBar } from '../../src/components/ConditionSummaryBar';
import { MessageTimeline, type TimelineEntry } from '../../src/components/MessageTimeline';
import { WelcomeEmptyState } from '../../src/components/WelcomeEmptyState';
import { WidgetHeader } from '../../src/components/WidgetHeader';
import type { AgentTurnRequest, ChatTurnResponse } from '../../src/lib/types';

// jsdom is an existing test dependency. Only the standard DOM fragment API is used.
const { JSDOM }: { JSDOM: { fragment(html: string): DocumentFragment } } = require('jsdom');
const noop = () => {};

/** Render the same presentation components as the expanded, idle widget. */
function widgetText(entries: TimelineEntry[], selected: string[], reply: ChatTurnResponse | null) {
  const h = React.createElement;
  const widget = h(React.Fragment, null,
    h(WidgetHeader, { badge: reply?.ui_badge ?? 'idle', started: reply !== null, onReset: noop, onCollapse: noop }),
    h(ConditionSummaryBar, { summary: reply?.condition_summary ?? null }),
    reply
      ? h(MessageTimeline, { entries, selected, busy: false, onToggle: noop, onCompare: noop, onMore: noop, onRetry: noop })
      : h(WelcomeEmptyState, { games: loadGameRules().games.map(g => ({ id: g.game_id, name: g.game_name })), onGame: noop, onExample: noop }),
    h(ChatInputFooter, { inputRef: { current: null }, value: '', busy: false, disclaimer: reply?.price_disclaimer ?? null,
      onChange: noop, onSend: noop }),
  );

  const dom = JSDOM.fragment(renderToStaticMarkup(widget));
  // The evaluation captures the desktop view with disclosures in their initial state.
  dom.querySelectorAll('.compact-comparison, details:not([open]) > :not(summary), svg, [aria-hidden="true"], [hidden]').forEach(el => el.remove());

  // Preserve the accessible name of icon-only controls, the visible placeholder,
  // and checkbox state. Never export raw markup, test IDs, URLs absent from the
  // visible copy, or the response envelope.
  for (const button of dom.querySelectorAll('button')) {
    if (!button.textContent.trim()) button.textContent = button.getAttribute('aria-label') ?? '';
  }
  for (const input of dom.querySelectorAll('textarea, input[type="checkbox"]')) {
    input.replaceWith(input.tagName === 'TEXTAREA'
      ? input.textContent || input.getAttribute('placeholder') || ''
      : input.hasAttribute('checked') ? ' ☑ ' : ' ☐ ');
  }
  for (const row of dom.querySelectorAll('tr')) {
    row.replaceChildren([...row.cells].map(cell => cell.textContent.trim()).join('  |  '));
  }
  for (const block of dom.querySelectorAll('header, footer, h2, h3, h4, h5, p, article, section, div, li, dt, dd, tr, button')) {
    block.prepend('\n');
    block.append('\n');
  }
  for (const chip of dom.querySelectorAll('.conditions strong, .conditions span, .games span')) chip.append(' ');
  return (dom.textContent ?? '').split('\n').map(line => line.trim()).filter(Boolean).join('\n');
}

/** One instance per case session; apply only accepted, complete responses. */
export class PageTextView {
  private entries: TimelineEntry[] = [];
  private selected: string[] = [];

  reset(): string {
    this.entries = [];
    this.selected = [];
    return widgetText([], [], null);
  }

  apply(request: AgentTurnRequest, response: ChatTurnResponse): string {
    if (response.response_kind === 'reset_done') return this.reset();
    const replaceBatch = !response.preserve_current_batch || Boolean(response.recommendation_batch);
    this.entries = this.entries.filter(entry => {
      if (entry.kind === 'error' || entry.kind === 'unable') return false;
      if (entry.kind === 'batch') return !replaceBatch;
      if (entry.kind === 'comparison') return !replaceBatch && !response.comparison_table && !response.clear_comparison;
      return true;
    });
    if (request.action === 'compare') this.selected = [...request.sku_ids];
    if (replaceBatch || response.clear_comparison || request.action === 'load_more') this.selected = [];
    const id = response.request_id;
    if (request.action === 'message') this.entries.push({ kind: 'user', id: id + '-user', text: request.text.trim() });
    if (response.assistant_text) this.entries.push({
      kind: response.response_kind === 'clarification' ? 'clarification' : 'answer', id: id + '-text', text: response.assistant_text,
    });
    if (response.recommendation_batch) this.entries.push({ kind: 'batch', id: id + '-batch', value: response.recommendation_batch });
    if (response.comparison_table) this.entries.push({ kind: 'comparison', id: id + '-comparison', value: response.comparison_table });
    if (response.unable_to_recommend) this.entries.push({ kind: 'unable', id: id + '-unable', value: response.unable_to_recommend });
    if (response.execution_error) this.entries.push({ kind: 'error', id: id + '-error', value: response.execution_error });
    return widgetText(this.entries, this.selected, response);
  }
}
