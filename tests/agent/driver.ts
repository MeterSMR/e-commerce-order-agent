import { randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import { getConfig } from '@/agent/config';
import { handleAgentTurn } from '@/agent/harness';
import { SessionStore } from '@/agent/session-store';
import type { ParsedTurnOutput } from '@/agent/schemas';
import type { LlmClient, LlmRequest, LlmResult } from '@/lib/openai';
import type { AgentTurnRequest, ChatTurnResponse } from '@/lib/types';
import { traceWriter, type TraceEvent } from '@/lib/trace';

type Patch = ParsedTurnOutput['requirement_patch'];
export function parseTurn(
  intents: ParsedTurnOutput['intents'],
  patch: Partial<Patch> = {},
  extra: Partial<Omit<ParsedTurnOutput, 'requirement_patch' | 'intents'>> = {},
): ParsedTurnOutput {
  return {
    intents, secondary_questions: [], is_synonym_rephrase: false,
    is_hypothetical_only: false, user_refused_clarification: false,
    confirmations: { accept_over_target_budget: null, accept_verifiable_experience_scope: null, accept_fallback_tier_game_ids: [] },
    target_reference: { scope: 'none', batch_indices_1based: [], mentioned_model_names: [],
      followup_game_name: null, followup_game_id: null, followup_tier_id: null },
    requirement_patch: {
      budget_action: 'keep', budget_kind: null, budget_value_1: null, budget_value_2: null,
      budget_preserves_existing_nature: false, games_action: 'keep', games: [],
      hardware_patch: { min_ram_gb: null, clear_ram: false, min_storage_gb: null,
        clear_storage: false, max_weight_kg: null, clear_weight: false, min_refresh_hz: null,
        clear_refresh_hz: false, screen_size_min_in: null, screen_size_max_in: null,
        clear_screen_size: false, os_family: null, clear_os: false },
      soft_preferences_action: 'keep', soft_preferences: [], mentioned_weight: false,
      mentioned_screen: false, experience_target_raw: null, unsupported_non_gaming_use_raw: null,
      detected_conflict_detail: null, ...patch,
    }, ...extra,
  };
}

export const league = { raw_game_name: '英雄联盟', mapped_game_id: 'GAME-01',
  necessity: 'required', requested_tier_raw: null, mapped_tier_id: null } as const;
export const shopping = (patch: Partial<Patch> = {}) => {
  const turn = parseTurn(['shopping_requirement'], { budget_action: 'set', budget_kind: 'hard_max',
    budget_value_1: 10000, games_action: 'merge', games: [league], ...patch });
  turn.requirement_patch.hardware_patch.min_ram_gb = 16;
  return turn;
};
export const first = ['ZOL-2137392', 'ZOL-2137416', 'ZOL-2139966'];
export const second = ['ZOL-2139965', 'ZOL-2128706', 'ZOL-2128664'];
export const third = ['ZOL-2130961', 'ZOL-2066357'];

export const tool = (name: string, args: unknown) => ({ name, arguments: args });
export const queries = (revision = 1, id = 'GAME-01', tier = 'min') => [
  tool('query_products', { requirement_revision: revision, mode: 'catalog_all', sku_ids: null, include_sources: true }),
  tool('query_game_rules', { requirement_revision: revision, queries: [{game_id: id, tier_id: tier}] }),
];
export const copies = (ids: string[], highlight = '符合当前预算与必玩游戏的配置要求。') =>
  ids.map(sku_id => ({ sku_id, highlights: [highlight], limitations: [] as string[] }));
export const comparisons = (ids: string[]) =>
  ids.map(sku_id => ({ sku_id, drawbacks: '—', selection_advice: '可结合预算与机身重量做取舍。' }));
export function submit(args: Record<string, unknown>) {
  return [tool('submit_reply', {card_copies: null, comparison_copies: null, unable_detail: null, answer_text: null, ...args})];
}
export const recommend = (ids: string[], text?: string) => submit({reply_kind: 'recommendation', card_copies: copies(ids, text)});
export const answer = (text: string) => submit({reply_kind: 'qa_answer', answer_text: text});
export const unable = (category: string) => submit({reply_kind: 'unable_to_recommend',
  unable_detail: { reason_category: category, title: '暂时无法推荐', explanation: '当前条件下无法确认合适机型。', next_steps: ['可补充或调整选购条件。'] } });
export const ask = (gap = 'missing_game', question = '你想玩英雄联盟、无畏契约、原神还是黑神话：悟空？') =>
  [tool('ask_clarification', { question, target_gap: gap })];

type Step = { mode: LlmRequest['mode']; reply: (request: LlmRequest, signal: AbortSignal) => unknown };
export const step = (mode: Step['mode'], output: unknown): Step => ({ mode, reply: () => output });
export const dynamic = (mode: Step['mode'], reply: Step['reply']): Step => ({ mode, reply });
export const fail = (mode: Step['mode'], status: number): Step => dynamic(mode, () => {
  throw Object.assign(new Error('injected model fault'), { status });
});
export const parse = (data: ParsedTurnOutput) => step('parse', data);
export const decide = (calls: ReturnType<typeof tool>[]) => step('decide', calls);
export const nextTargets = (r: LlmRequest) => (r.context as { target_sku_ids: string[] }).target_sku_ids;
export const recommendNext = () => dynamic('decide', r => recommend(nextTargets(r)));

type ActionPayload =
  | {action: 'message'; text: string}
  | {action: 'load_more'}
  | {action: 'compare'; sku_ids: string[]}
  | {action: 'retry'; failed_request_id: string};
type Dependencies = Parameters<typeof handleAgentTurn>[1];

export class Driver {
  readonly sessionId = randomUUID();
  readonly store = new SessionStore();
  readonly events: TraceEvent[] = [];
  readonly calls: LlmRequest[] = [];
  readonly unexpected: string[] = [];
  readonly script: Step[] = [];
  readonly deps: Dependencies;
  constructor(overrides: Partial<Dependencies> = {}) {
    const llm: LlmClient = {
      call: vi.fn(async (r: LlmRequest, signal: AbortSignal): Promise<LlmResult> => {
        this.calls.push(r);
        const next = this.script.shift();
        if (r.mode !== next?.mode) {
          const explanation = `Expected ${next?.mode ?? 'zero calls'}, received ${r.mode}`;
          this.unexpected.push(explanation);
          throw new Error(explanation);
        }
        return { output: await next.reply(r, signal), usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } };
      }),
    };
    this.deps = { store: this.store, llm, config: getConfig(),
      trace: { write: async events => {
        const tagged = events.map(e => ({ ...e, mock_llm: true }));
        this.events.push(...tagged);
        await traceWriter.write(tagged);
      } }, ...overrides };
  }
  get state() { return this.store.getOrCreate(this.sessionId); }
  request(payload: ActionPayload): AgentTurnRequest {
    return { session_id: this.sessionId, session_epoch: this.state.session_epoch,
      client_requirement_revision: this.state.requirements.requirement_revision, request_id: randomUUID(), ...payload };
  }
  async turn(payload: ActionPayload, ...steps: Step[]): Promise<ChatTurnResponse> {
    this.script.push(...steps);
    const response = await handleAgentTurn(this.request(payload), this.deps);
    expect(this.unexpected).toEqual([]);
    expect(this.script.map(s => s.mode)).toEqual([]);
    expect(response.httpStatus).toBe(200);
    expect(response.body).toHaveProperty('response_kind');
    return response.body as ChatTurnResponse;
  }
  message(text: string, ...steps: Step[]) { return this.turn({ action: 'message', text }, ...steps); }
  async start() {
    const response = await this.message('预算 10000 元以内，想玩英雄联盟，至少 16GB 内存',
      parse(shopping()), decide(queries()), decide(recommend(first)));
    expect(response.recommendation_batch?.cards.map(c => c.sku_id)).toEqual(first);
    return response;
  }
  traceEnd() {
    const event = this.events.filter(e => e.event_type === 'turn_end').at(-1);
    expect(event).toBeDefined();
    return event as NonNullable<typeof event> & Record<string, unknown>;
  }
}
