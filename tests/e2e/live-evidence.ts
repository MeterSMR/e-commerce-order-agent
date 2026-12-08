import { createHash } from 'node:crypto';
import { appendFile, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { getModelConfig } from '../../src/lib/model-config';
import type { ChatTurnResponse, EffectiveRequirements, TurnResponseKind } from '../../src/lib/types';

const traceKeys = [
  'request_id','session_id','requirement_revision','model_name','prompt_version','data_snapshots',
  'effective_requirements','is_substantive_change','changed_fields','pending_confirmations','entry_route',
  'call_mode','action_trace','action_interceptions','publish_gate_interceptions','format_retry_count',
  'tool_statuses','sku_evaluations','unknown_reasons','shown_sku_ids','llm_call_count','tool_call_count',
  'latency_ms','token_usage','estimated_cost','result_code','stop_reason',
];

const resultCodes: Record<TurnResponseKind, string> = {
  recommendation: 'R01', clarification: 'R03', unable_to_recommend: 'R02', execution_error: 'R04',
  comparison: 'COMPARE', qa_answer: 'QA', exhausted_batch: 'EXHAUSTED', task_ended: 'QA', reset_done: 'RESET',
};

type RecordFields = Record<string, unknown>;
export type Summary = RecordFields & { effective_requirements: EffectiveRequirements };
type TurnIdentity = Pick<ChatTurnResponse, 'session_id' | 'session_epoch' | 'requirement_revision' | 'response_kind'>
  & {request_id?: string};
type CaseIdentity = { caseId: string; repeat: number; date: string };
const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0,12);

function ensure(condition: unknown, message: string): asserts condition {
  // Never print the actual trace in an error; a failed privacy check may be handling a secret.
  if (!condition) throw new Error(message);
}

/** Join a public response to its private, pseudonymous turn and copy only verified events. */
export async function archiveLiveTurn(dir: string, response: TurnIdentity, expected: TurnResponseKind, run: CaseIdentity) {
  const session = hash(response.session_id);
  const matches = new RegExp('^local-[0-9]{8}-' + session.slice(0,8) + '\\.jsonl$');
  const filenames = (await readdir(dir)).filter(file => matches.test(file));
  const events: RecordFields[] = [];
  for (const filename of filenames) {
    const lines = (await readFile(path.join(dir,filename),'utf8')).trim().split('\n');
    for (const line of lines.filter(Boolean)) {
      const event: RecordFields = JSON.parse(line);
      if (event.session_id === session) events.push(event);
    }
  }

  const requestedId = response.request_id;
  const starts = events.filter(e => e.event_type === 'turn_start' && (
    requestedId ? e.request_id === requestedId || e.request_id === hash(requestedId)
      : e.entry_route === 'reset' && e.session_epoch === response.session_epoch
  ));
  ensure(starts.length === 1, '每轮必须严格关联一条 turn_start，重开按新 epoch 关联');
  const records = events.filter(e => e.request_id === starts[0]!.request_id);
  const ends = records.filter(e => e.event_type === 'turn_end');
  ensure(ends.length === 1 && records.at(-1) === ends[0], '每轮必须有唯一且完整的 turn_end');
  const summary = ends[0]!;
  for (const key of traceKeys) ensure(Object.hasOwn(summary,key), 'Trace 缺少字段 ' + key);
  const selected = getModelConfig();
  for (const event of [starts[0]!, summary]) {
    ensure(event.model_provider === selected.provider && event.model_name === selected.model,
      'Trace 服务商或模型与本次真实评测配置不一致');
  }
  ensure(records.every(e => !e.mock_llm && e.session_id === session), '真实评测不能混入其他会话或模拟记录');
  ensure(summary.session_epoch === response.session_epoch && summary.requirement_revision === response.requirement_revision,
    'Trace 修订号或会话版本与浏览器收到的响应不一致');
  ensure(summary.result_code === resultCodes[response.response_kind], 'Trace 终态与实际响应不一致');
  const meta = starts[0]!.user_input_meta as {raw_text_for_eval?: unknown} | null;
  ensure(meta === null || meta?.raw_text_for_eval === null, '真实评测不能归档原始用户文本');
  const json = JSON.stringify(records);
  ensure(!json.includes(response.session_id) && !/"(?:reasoning|reasoning_content|authorization|(?:ARK_|OPENAI_)?API_KEY)"\s*:|sk-[A-Za-z0-9_-]{15,}/i.test(json), 'Trace 未通过凭据、隐私与隐藏推理检查');
  for (const key of [process.env.ARK_API_KEY, process.env.OPENAI_API_KEY]) {
    const secret = key?.trim();
    ensure(!secret || !json.includes(secret), 'Trace 包含服务端凭据');
  }

  const archiveId = `eval-${run.date}-${run.caseId}-r${run.repeat}-${session}`;
  const output = records.map(event => JSON.stringify({
    ...event, source_run_id: event.run_id, run_id: archiveId,
    evaluation_case: run.caseId, evaluation_repeat: run.repeat,
    ...(event.event_type === 'turn_end' ? { expected_response_kind: expected, actual_response_kind: response.response_kind } : {}),
  })).join('\n')+'\n';
  await appendFile(path.join(dir,archiveId+'.jsonl'),output,{mode:0o600});

  // A failed real turn is still evidence and stays in the evaluation archive.
  if (response.response_kind === 'reset_done' && !requestedId) {
    ensure(summary.llm_call_count === 0 && summary.tool_call_count === 0, '点击重开必须零模型、零工具调用');
  } else if (response.response_kind !== 'execution_error' && response.response_kind !== 'exhausted_batch') {
    ensure(Number(summary.llm_call_count) > 0, '该真实评测回合没有记录模型调用');
  }
  return summary as Summary;
}
