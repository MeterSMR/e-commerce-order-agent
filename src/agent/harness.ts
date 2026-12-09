import 'server-only';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ZodError } from 'zod';
import type { AgentTurnRequest, ChatTurnResponse, ExecutionErrorVM, ParsedTurnOutput, RetryContext, SessionState } from '@/lib/types';
import { openaiClient, type LlmClient, type LlmRequest } from '@/lib/openai';
import { getEnv } from '@/lib/env';
import { traceWriter, TurnTrace, type TraceWriter } from '@/lib/trace';
import { sliceNextBatch } from '@/rules/ranking';
import { getConfig, type HarnessConfig } from './config';
import { getSessionStore, type SessionStore } from './session-store';
import { makeResponse, type TurnRuntime } from './context-builder';
import { runMode1Parse } from './mode1-parse';
import { runMode2ActionLoop } from './mode2-decide';
import { runMode3BatchWrite, runMode3CompareWrite } from './mode3-write';
import { reduceRequirementsAndRoute } from './requirement-reducer';

export interface HarnessDeps {
  llm: LlmClient;
  config: HarnessConfig;
  store: SessionStore;
  trace: TraceWriter;
  queryProducts?: TurnRuntime['queryProducts'];
  queryGameRules?: TurnRuntime['queryGameRules'];
}
export function defaultDependencies(): HarnessDeps {
  return { llm: openaiClient, config: getConfig(), store: getSessionStore(), trace: traceWriter };
}

function problem(httpStatus: 400 | 409 | 503, code: string, message: string) {
  return { httpStatus, body: { code, message } };
}
type HttpProblem = ReturnType<typeof problem>;
type TurnResult = HttpProblem | { httpStatus: 200; body: ChatTurnResponse };

function abortError(signal: AbortSignal) {
  return new Error(signal.reason === 'RESET' ? 'RESET' : 'TIMEOUT');
}

// Tool doubles and some gateways can ignore AbortSignal. Stop waiting, and never let a
// detached promise commit a result after the turn loses ownership of the session.
function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function transient(error: unknown) {
  if (!(error instanceof Error)) return false;
  const status = 'status' in error ? error.status : undefined;
  if (typeof status === 'number') return [429, 500, 502, 503, 504].includes(status);
  const code = 'code' in error ? error.code : undefined;
  return ['APIConnectionError', 'APIConnectionTimeoutError'].includes(error.name)
    || error.message === 'TIMEOUT' || (typeof code === 'string' && ['ECONNRESET','ETIMEDOUT','EAI_AGAIN'].includes(code));
}

const outcomes = {
  recommendation: ['R01', 'completed'], clarification: ['R03', 'waiting_user'],
  unable_to_recommend: ['R02', 'unable_to_recommend'], execution_error: ['R04', 'model_error'],
  exhausted_batch: ['EXHAUSTED', 'completed'], reset_done: ['RESET', 'completed'],
  comparison: ['COMPARE', 'completed'], qa_answer: ['QA', 'completed'], task_ended: ['QA', 'completed'],
} as const;

function remember(session: SessionState, req: AgentTurnRequest, res: ChatTurnResponse) {
  if (res.response_kind !== 'clarification') session.awaiting_clarification = null;
  const common = { request_id: req.request_id, requirement_revision: res.requirement_revision, created_at: new Date().toISOString() };
  if (req.action === 'message') session.history.push({ role: 'user', text: req.text, ...common });
  const note = res.assistant_text ?? res.unable_to_recommend?.explanation ?? res.recommendation_batch?.batch_header_summary
    ?? res.execution_error?.message ?? (res.comparison_table ? '已比较当前选中的机型。' : null);
  if (note) session.history.push({ role: 'assistant', text: note, outcome: res.response_kind === 'clarification' ? 'R03' : undefined, ...common });
  session.history = session.history.slice(-12);
}

export async function handleAgentTurn(req: AgentTurnRequest, deps: HarnessDeps): Promise<TurnResult> {
  getEnv(); // Validate server configuration before acquiring a session lock.
  const { store, config } = deps;
  let owner: SessionState;
  try { owner = store.getOrCreate(req.session_id); }
  catch { return problem(503, 'SESSION_CAPACITY', '服务繁忙，请稍后重试。'); }
  if (owner.session_epoch !== req.session_epoch) return problem(409, 'STALE_EPOCH', '会话已重置。');
  if (owner.in_flight) return problem(409, 'SESSION_BUSY', '上一请求仍在处理中。');
  if (owner.requirements.requirement_revision !== req.client_requirement_revision) {
    return problem(409, 'STALE_REVISION', '条件已经更新。');
  }
  if (owner.task_ended && req.action !== 'message') {
    return problem(400, 'TASK_ENDED', '本次选购已结束，可发送新需求。');
  }
  if (req.action === 'retry') {
    const ctx = owner.retry_context;
    if (!ctx || ctx.failed_request_id !== req.failed_request_id || ctx.retry_used || ctx.requirement_revision !== req.client_requirement_revision) {
      return problem(400, 'RETRY_EXHAUSTED', '该操作已不可重试。');
    }
  }
  const lock = store.tryAcquireLock(owner, req.request_id);
  if (!lock) return problem(409, 'SESSION_BUSY', '上一请求仍在处理中。');
  const controller = lock.abort_controller;
  const {signal} = controller;
  const deadline = Date.now() + config.REQUEST_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort('TIMEOUT'), config.REQUEST_TIMEOUT_MS);
  const session: SessionState = structuredClone({ ...owner, in_flight: null });
  const trace = new TurnTrace(deps.trace, session, req.action, req.request_id, config, req.action === 'message' ? req.text : undefined);
  const retry = req.action === 'retry' ? session.retry_context : null;
  if (retry) session.awaiting_clarification = retry.awaiting_clarification_before_failure ?? null;
  const priorClarification = session.awaiting_clarification;
  let usedBeforeAction = session.clarification_used;
  let parsed = retry?.frozen_parsed_turn;
  let direct = retry?.direct_write_payload;
  let textToParse = req.action === 'message' ? req.text : retry?.unparsed_text;
  let changed = retry?.condition_changed_in_failed_turn ?? false;
  let resultCode = 'CANCELLED', stopReason = 'cancelled_by_reset';
  const assertActive = () => {
    if (signal.aborted) throw abortError(signal);
    if (owner.in_flight !== lock) throw new Error('RESET');
    if (Date.now() >= deadline) { controller.abort('TIMEOUT'); throw new Error('TIMEOUT'); }
  };
  const correct = () => {
    if (trace.corrections >= config.MAX_CORRECTION_RETRIES) throw new Error('GATE_EXHAUSTED');
    trace.corrections++;
  };
  const call = async (request: LlmRequest) => {
    for (;;) {
      assertActive();
      if (trace.llmCalls >= config.MAX_TOTAL_LLM_CALLS) throw new Error('GATE_EXHAUSTED');
      trace.llmCalls++;
      trace.callMode = request.mode === 'parse' ? 'mode1_only' : request.mode === 'decide' ? 'mode2_loop' : 'mode3_direct';
      const perCall = AbortSignal.timeout(Math.max(1, Math.min(config.LLM_CALL_TIMEOUT_MS, deadline - Date.now())));
      const callSignal = AbortSignal.any([signal, perCall]);
      try {
        const result = await untilAbort(deps.llm.call(request, callSignal), callSignal);
        assertActive();
        if (result.usage) {
          for (const k of Object.keys(trace.usage) as (keyof typeof trace.usage)[]) trace.usage[k] += result.usage[k];
        }
        return result.output;
      } catch (error) {
        if (!signal.aborted || signal.reason === 'TIMEOUT') trace.modelCallFailed(request.mode, error);
        assertActive();
        if (trace.transientRetries >= config.MAX_TRANSIENT_RETRIES || deadline - Date.now() < 8000
          || (!perCall.aborted && !transient(error))) throw (perCall.aborted ? new Error('TIMEOUT') : error);
        trace.transientRetries++;
        await delay(500, undefined, { signal });
      }
    }
  };
  const rt: TurnRuntime = {
    session, req, signal, config, assertActive, correct, changedFields: retry?.changed_fields ?? [],
    event: (type, details) => trace.event(type, details),
    call: (mode, context, tools, answerCapabilities) => call({mode, context, tools, answerCapabilities}),
    queryProducts: deps.queryProducts, queryGameRules: deps.queryGameRules,
  };
  const writeBatch = () => {
    const target = sliceNextBatch(session.ranked_qualified_sku_ids, session.shown_sku_ids).batchSkuIds;
    direct = { kind: 'load_more', target_sku_ids: target };
    return runMode3BatchWrite(rt, target);
  };
  const run = async (): Promise<ChatTurnResponse> => {
    if (req.action !== 'retry') session.retry_context = null;
    if (req.action === 'load_more') return writeBatch();
    if (req.action === 'compare') direct = {kind: 'compare', target_sku_ids: req.sku_ids};
    if (direct) return direct.kind === 'compare' ? runMode3CompareWrite(rt, direct.target_sku_ids) : runMode3BatchWrite(rt, direct.target_sku_ids);
    if (!parsed && textToParse) {
      let feedback: string | undefined;
      for (;;) {
        try { parsed = await runMode1Parse(session, textToParse, call, feedback); break; }
        catch (error) {
          if (!(error instanceof ZodError)) throw error;
          correct();
          feedback = '解析结果与需求结构不符，请重新提取为完整的指定结构。';
        }
      }
      assertActive();
      trace.event('mode1_parse', { intents: parsed.intents });
      const reduction = reduceRequirementsAndRoute(session, parsed);
      changed = reduction.substantiveChange;
      rt.changedFields = reduction.changedFields;
      trace.changedFields = reduction.changedFields;
      trace.event('state_transition', {});
      textToParse = undefined;
      if (reduction.shortcut === 'reset') {
        // Reset only after the awaiting caller has checked the current lock.
        return makeResponse(rt, 'reset_done');
      }
      if (reduction.shortcut === 'end_task' || reduction.shortcut === 'cancel_comparison') {
        const end = reduction.shortcut === 'end_task';
        if (end) {
          session.current_batch_sku_ids = [];
          session.current_batch_cards = null;
          session.last_comparison_table = null;
          session.ranked_qualified_sku_ids = [];
        }
        const response = makeResponse(rt, end ? 'task_ended' : 'qa_answer');
        response.assistant_text = end ? '本次选购已结束。' : '已收起对比表。';
        response.clear_comparison = !end;
        return response;
      }
      if (session.task_ended) {
        const response = makeResponse(rt, 'task_ended');
        response.assistant_text = '上次选购已结束，可发送新的选购需求。';
        return response;
      }
      if (reduction.shortcut === 'load_more') return writeBatch();
    }
    if (!parsed) throw new Error('MODEL_ERROR');
    usedBeforeAction = session.clarification_used;
    return runMode2ActionLoop(rt, parsed);
  };

  const commit = () => Object.assign(owner, structuredClone({ ...session, in_flight: null }), { in_flight: lock });
  try {
    let response = await untilAbort(run(), signal);
    assertActive();
    if (response.response_kind === 'reset_done') {
      const fresh = store.resetSession(req.session_id, req.session_epoch)!;
      Object.assign(session, fresh);
      response = makeResponse(rt, 'reset_done');
    } else {
      session.retry_context = null;
      remember(session, req, response);
      commit();
    }
    [resultCode, stopReason] = outcomes[response.response_kind];
    return { httpStatus: 200, body: response };
  } catch (error) {
    if (signal.reason === 'RESET') return problem(409, 'STALE_EPOCH', '请求已因重新开始中止。');
    const message = error instanceof Error ? error.message : '';
    if (message === 'INVALID_COMPARE') {
      stopReason = 'invalid_compare';
      return problem(400, 'INVALID_COMPARE', '仅可对比当前批次的两到三款机型。');
    }
    const errorCode: ExecutionErrorVM['error_code'] = signal.aborted || message === 'TIMEOUT' ? 'TIMEOUT'
      : message === 'DATA_ERROR' ? 'DATA_ERROR' : message === 'GATE_EXHAUSTED' ? 'GATE_EXHAUSTED' : 'MODEL_ERROR';
    // A failed publication never advances a batch. A reduced requirement change
    // invalidates every previous display even when the subsequent model call fails.
    session.clarification_used = usedBeforeAction;
    session.current_batch_sku_ids = changed ? [] : owner.current_batch_sku_ids;
    session.current_batch_cards = changed ? null : owner.current_batch_cards;
    session.shown_sku_ids = changed ? [] : owner.shown_sku_ids;
    session.last_comparison_table = changed ? null : owner.last_comparison_table;
    const ctx: RetryContext = { failed_request_id: req.request_id, requirement_revision: session.requirements.requirement_revision,
      entry_mode: direct ? 'direct_write' : 'action_loop', retry_used: retry ? 1 : 0,
      condition_changed_in_failed_turn: changed, frozen_parsed_turn: parsed, direct_write_payload: direct,
      awaiting_clarification_before_failure: priorClarification,
      unparsed_text: parsed ? undefined : textToParse, changed_fields: rt.changedFields };
    session.retry_context = ctx;
    const response = makeResponse(rt, 'execution_error');
    response.preserve_current_batch = !changed;
    response.execution_error = { error_code: errorCode, failed_request_id: req.request_id, can_retry: !retry,
      message: errorCode === 'TIMEOUT' ? '本次核验超时，请稍后再试。' : '本次处理未完成，请稍后再试。' };
    remember(session, req, response);
    commit();
    resultCode = 'R04'; stopReason = errorCode.toLowerCase();
    return { httpStatus: 200, body: response };
  } finally {
    clearTimeout(timer);
    store.releaseLockIfOwner(owner, req.request_id);
    await trace.end(resultCode, stopReason);
  }
}

export async function handleAgentReset(req: {session_id: string; session_epoch: number}, deps: HarnessDeps) {
  let fresh: SessionState | null;
  try { fresh = deps.store.resetSession(req.session_id, req.session_epoch); }
  catch { return problem(503, 'SESSION_CAPACITY', '服务繁忙，请稍后重试。'); }
  if (!fresh) return problem(409, 'STALE_EPOCH', '会话已重置。');
  const trace = new TurnTrace(deps.trace, fresh, 'reset', randomUUID(), deps.config);
  await trace.end('RESET', 'completed');
  return { httpStatus: 200, body: { session_id: fresh.session_id, session_epoch: fresh.session_epoch,
    requirement_revision: 0, response_kind: 'reset_done' } };
}
