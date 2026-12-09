import 'server-only';
import { createHash } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { EffectiveRequirements, SessionState } from './types';
import { getEnv } from './env';
import type { LlmRequest } from './openai';
import type { ModelConfig } from './model-config';
import { SYSTEM_PROMPT_VERSION } from '@/agent/prompts';
import type { HarnessConfig } from '@/agent/config';

export interface TraceEvent extends Record<string, unknown> {
  run_id: string;
  session_id: string;
  request_id: string;
  event_type: string;
}
export interface TraceWriter { write(events: TraceEvent[]): Promise<void> }
export const traceWriter: TraceWriter = {
  async write(events) {
    const env = getEnv();
    if (!env.ENABLE_TRACE_LOG || !events.length) return;
    const dir = path.resolve(env.TRACE_DIR);
    await mkdir(dir, { recursive: true });
    await appendFile(path.join(dir, events[0]!.run_id + '.jsonl'), events.map(e => JSON.stringify(e)).join('\n') + '\n', { mode: 0o600 });
  },
};

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);
const dataSnapshots = {
  catalog_xlsx: 'Laptop_Product_Catalog_V1.0.xlsx (2026-11-05)',
  rules_xlsx: 'Laptop_Suitability_Rules_V1.0.xlsx',
  rules_confirmed_at: '2026-11-09',
  laptop_cpu_csv: 'cpu-mark-pc114-20261116/cpu-mark.csv (2026-11-16)',
  desktop_cpu_xlsx: 'PassMark_Desktop_CPU_20261125.xlsx (2026-11-25)',
  gpu_csv: 'gpu-mark.csv (V1.0)',
};
function redactText(text: string) {
  for (const key of [process.env.ARK_API_KEY, process.env.OPENAI_API_KEY]
    .map(value => value?.trim()).filter((v): v is string => Boolean(v)).sort((a, b) => b.length - a.length)) {
    text = text.replaceAll(key, '[已脱敏]');
  }
  return text.replace(/(?:Bearer\s+\S+|sk-[\w-]+|[\w.+%-]+@[\w.-]+\.[A-Za-z]+|(?<!\d)1[3-9]\d{9}(?!\d)|https?:\/\/\S+)/gi, '[已脱敏]');
}

// Free-form fields may quote personal details even when the parse itself is structured.
function summarizedRequirements(r: EffectiveRequirements) {
  return {
    requirement_revision: r.requirement_revision, budget: r.budget, hardware: r.hardware,
    games: r.games.map(g => ({ game_id: g.game_id, necessity: g.necessity, resolved_tier_id: g.resolved_tier_id,
      used_default_tier: g.used_default_tier, tier_supported: g.tier_supported })),
    soft_preferences: r.soft_preferences.map(p => ({ key: p.key, priority: p.priority,
      brand_hashes: p.brand_values?.map(hash) })),
    mentioned_attributes: r.mentioned_attributes,
    experience_target: r.experience_target && { accepted_verifiable_scope: r.experience_target.accepted_verifiable_scope },
  };
}

function evaluationSnapshot(s: SessionState) {
  const unknownReasons: Record<string, string[]> = {};
  const skuEvaluations = Object.values(s.evaluations).map(e => {
    const reasons = [...e.hard_eval.unknown_reasons];
    const gameChecks = Object.entries({ ...e.required_game_evals, ...e.optional_game_evals }).map(([key, g]) => {
      for (const k of g.unknown_dimensions) reasons.push(key + ' ' + g.dimensions[k].reason);
      return { key, overall: g.overall, dimensions: Object.fromEntries(
        Object.entries(g.dimensions).map(([k, d]) => [k, d.status])
      ) };
    });
    if (reasons.length) unknownReasons[e.sku_id] = reasons;
    return { sku_id: e.sku_id, hard_overall: e.hard_eval.overall,
      hard_dimensions: Object.fromEntries(Object.entries(e.hard_eval.dimensions).map(([k,d])=>[k,d.status])),
      evaluated_at_revision: e.evaluated_at_revision, game_checks: gameChecks, qualification: e.overall_status };
  });
  return { sku_evaluations: skuEvaluations, unknown_reasons: unknownReasons };
}

const allowedActions = ['submit_reply', 'ask_clarification', 'query_game_rules', 'query_products'];
const safeAction = (name: unknown) => allowedActions.includes(String(name)) ? String(name) : 'unknown_action';

export class TurnTrace {
  private events: TraceEvent[] = [];
  private readonly started = Date.now();
  private readonly sessionHash: string;
  private readonly runId: string;
  private readonly id: string;
  private readonly model: string;
  private readonly provider: ModelConfig['provider'];
  private actions: string[] = [];
  private interceptions: Record<string, unknown>[] = [];
  private gateInterceptions: { stage: string; code: string }[] = [];
  private statuses: Record<string, unknown>[] = [];
  llmCalls = 0;
  transientRetries = 0;
  corrections = 0;
  changedFields: string[] = [];
  callMode = 'none';
  usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  constructor(private writer: TraceWriter, private s: SessionState, private entry: string, requestId: string, config: HarnessConfig, userText?: string) {
    const env = getEnv();
    this.model = env.model;
    this.provider = env.provider;
    this.sessionHash = hash(s.session_id);
    const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    this.runId = 'local-' + date + '-' + this.sessionHash.slice(0, 8);
    this.id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(requestId) ? requestId : hash(requestId);
    this.emit('turn_start', {
      entry_route: entry, model_name: this.model, model_provider: this.provider, prompt_version: SYSTEM_PROMPT_VERSION, data_snapshots: dataSnapshots,
      harness_config: { request_timeout_ms: config.REQUEST_TIMEOUT_MS, max_action_steps: config.MAX_ACTION_STEPS,
        max_correction_retries: config.MAX_CORRECTION_RETRIES, max_transient_retries: config.MAX_TRANSIENT_RETRIES },
      user_input_meta: userText !== undefined ? { char_length: userText.length, sha256_prefix: hash(userText),
        raw_text_for_eval: env.TRACE_INCLUDE_RAW_USER_TEXT ? redactText(userText) : null } : null,
    });
  }
  // Vercel Runtime Logs are available even when the JSONL trace directory is read-only.
  modelCallFailed(mode: LlmRequest['mode'], error: unknown) {
    if (process.env.VERCEL_ENV !== 'preview') return;
    const status = error instanceof Error && 'status' in error ? error.status : null;
    console.warn(JSON.stringify({
      event: 'agent_model_call_failed', request_id: this.id, mode,
      provider: this.provider, model: redactText(this.model).slice(0, 100),
      upstream_status: typeof status === 'number' && Number.isInteger(status)
        && status >= 100 && status <= 599 ? status : null,
    }));
  }
  private emit(event_type: string, payload: Record<string, unknown>) {
    this.events.push({ ...payload, schema_version: '1.0', run_id: this.runId, session_id: this.sessionHash,
      request_id: this.id, session_epoch: this.s.session_epoch, requirement_revision: this.s.requirements.requirement_revision,
      event_type, timestamp: new Date().toISOString() });
  }
  event(type: string, details: Record<string, unknown>) {
    // Only accept the projection of each event needed for evaluation.
    switch (type) {
      case 'mode1_parse':
        this.actions.push('mode1_parse');
        this.emit(type, { intents: details.intents }); break;
      case 'mode3_write':
        this.actions.push('mode3_write');
        this.emit(type, { kind: details.kind, sku_ids: details.sku_ids }); break;
      case 'mode2_step': {
        const actions = Array.isArray(details.actions) ? details.actions.map(safeAction) : [];
        this.actions.push(...actions);
        this.emit(type, { step: details.step, actions }); break;
      }
      case 'tool_call': {
        const status = { tool: safeAction(details.tool), status: details.status, error_type: details.error_type };
        this.statuses.push(status);
        this.emit(type, status); break;
      }
      case 'action_intercept': {
        const item = { step: details.step, action: safeAction(details.action), reason: redactText(String(details.reason)).slice(0, 160) };
        this.interceptions.push(item);
        this.emit(type, item); break;
      }
      case 'publish_gate': {
        const violations = Array.isArray(details.violations) ? details.violations.map(v => ({ stage: String(v.stage), code: String(v.code) })) : [];
        this.gateInterceptions.push(...violations);
        this.emit(type, { passed: details.passed, violations }); break;
      }
      case 'rules_eval':
        this.emit(type, { hard_pass_count: details.hard_pass_count, hard_fail_count: details.hard_fail_count,
          hard_unknown_count: details.hard_unknown_count, qualified_sku_ids: details.qualified_sku_ids,
          tool_statuses: [...this.statuses], ...evaluationSnapshot(this.s) }); break;
      case 'state_transition': this.emit(type, this.stateSummary()); break;
    }
  }
  private stateSummary() {
    return { effective_requirements: summarizedRequirements(this.s.requirements),
      is_substantive_change: this.changedFields.length > 0, changed_fields: this.changedFields,
      pending_confirmations: this.s.pending_confirmations.map(p => p.type) };
  }
  async end(result: string, stop: string) {
    this.emit('turn_end', { entry_route: this.entry, call_mode: this.callMode,
      model_name: this.model, model_provider: this.provider, prompt_version: SYSTEM_PROMPT_VERSION, data_snapshots: dataSnapshots,
      ...this.stateSummary(), action_trace: this.actions, action_interceptions: this.interceptions,
      publish_gate_interceptions: this.gateInterceptions, format_retry_count: this.corrections,
      tool_statuses: this.statuses, ...evaluationSnapshot(this.s), shown_sku_ids: [...this.s.shown_sku_ids],
      llm_call_count: this.llmCalls, tool_call_count: this.statuses.filter(t => t.status !== 'cached').length,
      transient_retry_count: this.transientRetries, clarification_used_after: this.s.clarification_used,
      latency_ms: Date.now() - this.started, token_usage: this.usage, estimated_cost: null,
      result_code: result, stop_reason: stop,
    });
    try { await this.writer.write(this.events); }
    catch { console.warn('Agent trace write failed'); }
  }
}
