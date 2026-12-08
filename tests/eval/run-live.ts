import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadEnvConfig } from '@next/env';
import { z } from 'zod';
import { defaultDependencies, handleAgentReset, handleAgentTurn, type HarnessDeps } from '@/agent/harness';
import { SessionStore } from '@/agent/session-store';
import { loadGameRules, loadProducts } from '@/lib/data-loader';
import { getEnv } from '@/lib/env';
import type { ModelConfig } from '@/lib/model-config';
import type { AgentTurnRequest, ChatTurnResponse, SessionState } from '@/lib/types';
import type { TraceEvent } from '@/lib/trace';
import { PageTextView } from './page-text';
import { withOpenAIUsage, type ApiCallUsage } from './usage';

const PILOT = ['C001', 'C051', 'C053'];
const stepSchema = z.discriminatedUnion('action', [
  z.object({action: z.literal('message'), text: z.string().min(1).max(1000)}),
  z.object({action: z.literal('compare'), indices: z.array(z.number().int().min(1).max(3)).min(2).max(3)}),
  z.object({action: z.literal('load_more')}), z.object({action: z.literal('reset')}),
]);
const caseSchema = z.object({
  id: z.string().regex(/^C\d{3}$/), sheet: z.string(), core: z.boolean(), steps: z.array(stepSchema).min(1), setup_count: z.number().int().nonnegative(),
});
type EvalCase = z.infer<typeof caseSchema>;
type EvalStep = z.infer<typeof stepSchema>;
type ResetResponse = Pick<ChatTurnResponse, 'session_id'|'session_epoch'|'requirement_revision'> & {response_kind: 'reset_done'};
type PublicResponse = ChatTurnResponse | ResetResponse;
type Actions = AgentTurnRequest | {action:'reset'; session_id:string; session_epoch:number};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
// Preserve the original workbook fingerprint when selecting a subset or resuming an older run.
const fingerprint = ({id,sheet,steps,setup_count}: EvalCase) => hash(JSON.stringify({id,sheet,steps,setup_count}));
const sessionId = (batch: string, id: string, source: string) => hash('synthetic-'+batch+'/'+id+'/'+source);

type Identity = Pick<ModelConfig, 'provider'|'model'>;
const legacy: Identity = {provider:'openai', model:'gpt-6.2-sol'};
const sameIdentity = (a: Partial<Identity> | null, b: Identity) => a?.provider === b.provider && a.model === b.model;
const identitySchema = z.object({provider:z.enum(['ark','openai']), model:z.string().min(1)}).strict();

function scrub<T>(data: T): T {
  const secrets = [process.env.ARK_API_KEY?.trim(), process.env.OPENAI_API_KEY?.trim()].filter((s): s is string => !!s);
  const json = JSON.stringify(data, (field, value: unknown) => {
    if (/^(authorization|api[_-]?key|(?:openai|ark)_api_key|reasoning(_content)?|system_prompt|headers)$/i.test(field)) throw new Error('归档包含非公开字段');
    if (typeof value !== 'string') return value;
    const text = secrets.reduce((v,secret) => v.replaceAll(secret, '[凭据已脱敏]'), value);
    return text.replace(/\bBearer\s+[^\s"'<>]+|\bsk-[\w-]{10,}|[\w.+%-]+@[\w.-]+\.[A-Za-z]+|(?<!\d)1[3-9]\d{9}(?!\d)/gi, '[已脱敏]');
  });
  return JSON.parse(json) as T;
}

async function readOptional<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(file, 'utf8')) as T; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e; }
}

async function atomic(file: string, content: string) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  await writeFile(tmp, content, {mode: 0o600, flag: 'wx'});
  await rename(tmp, file);
}

function checkpoint(s: SessionState) {
  const {session_id, products, rule_cache, in_flight, retry_context, ...fields} = s;
  // Retry is not a workbook operation. Materialize the immutable snapshots locally on recovery.
  return scrub({...fields, product_ids:products.map(p => p.sku_id), rule_keys:Object.keys(rule_cache)});
}
function restore(target: SessionState, state: ReturnType<typeof checkpoint>) {
  const {product_ids, rule_keys, ...fields} = state;
  const items = new Map(loadProducts().items.map(p => [p.sku_id,p]));
  const tiers = new Map(loadGameRules().games.flatMap(g => g.tiers.map(t => [
    g.game_id + ':' + t.tier_id, {...t, game_id:g.game_id, game_name:g.game_name},
  ] as const)));
  Object.assign(target, fields, {
    products: product_ids.map(id => items.get(id)!),
    rule_cache: Object.fromEntries(rule_keys.map(k => [k, tiers.get(k)!])),
    last_active_at: Date.now(), in_flight: null, retry_context:null,
  });
}

function requestFor(step: EvalStep, s: SessionState): Actions | null {
  const common = {session_id:s.session_id, session_epoch:s.session_epoch};
  if (step.action === 'reset') return {...common, action:'reset'};
  const ids = {...common, request_id:randomUUID(), client_requirement_revision:s.requirements.requirement_revision};
  if (step.action === 'message') return {...ids, action:'message', text:step.text};
  if (step.action === 'load_more') return s.current_batch_sku_ids.length ? {...ids, action:'load_more'} : null;
  const selected = step.indices.flatMap(i => s.current_batch_sku_ids[i-1] ?? []);
  return selected.length === step.indices.length ? {...ids, action:'compare', sku_ids:selected} : null;
}

interface Receipt extends Partial<Identity> {
  fingerprint: string;
  index: number;
  step: EvalStep;
  http_status: number;
  response: PublicResponse | null;
  error_code: string | null;
  api_calls: ApiCallUsage[];
  events: TraceEvent[];
  wall_ms: number;
  state: ReturnType<typeof checkpoint>;
}

async function invoke(req: Actions, deps: HarnessDeps) {
  if (req.action !== 'reset') return handleAgentTurn(req, deps);
  return handleAgentReset(req, deps);
}

// --pilot / --all exclusively use the official SDK through the unmodified application Harness.
async function perform(c: EvalCase,index:number,request:Actions,deps:HarnessDeps,events:TraceEvent[],source:string,batch:string,model:Identity):Promise<Receipt> {
  const start = performance.now();
  const {result, calls} = await withOpenAIUsage(() => invoke(request, deps));
  const wall = Math.round(performance.now() - start);
  const anon = hash(request.session_id).slice(0,12);
  const publicEvents:TraceEvent[] = events.map(event => ({...event, run_id:batch+'-'+c.id, source_run_id:event.run_id, evaluation_case:c.id}));
  if (publicEvents.some(e => e.session_id !== anon || !traceMatches(e,model) || e.mock_llm ||
      (e.user_input_meta as Record<string,unknown> | undefined)?.raw_text_for_eval != null)) throw new Error(c.id + ' 会话、模型来源或 Trace 脱敏校验失败');
  const raw = result.body;
  let response: PublicResponse | null = null;
  if ('response_kind' in raw) {
    if (raw.session_id !== request.session_id) throw new Error(c.id + ' 收到其他会话响应');
    response = {...raw, session_id:anon} as PublicResponse;
  }
  return scrub({
    ...model,fingerprint:source,index,step:c.steps[index]!,http_status:result.httpStatus,response,
    error_code:'code' in raw ? raw.code : null, api_calls:calls, events:publicEvents, wall_ms:wall,
    state:checkpoint(deps.store.getOrCreate(request.session_id)),
  });
}

function actualUsage(calls: ApiCallUsage[], model: Identity) {
  function sum(k: 'prompt_tokens'|'cached_input_tokens'|'completion_tokens'|'total_tokens') {
    if (calls.some(c => c[k] === null)) return null;
    return calls.reduce((n,c) => n + c[k]!,0);
  }
  const prompt = sum('prompt_tokens'), cached = sum('cached_input_tokens'), completion = sum('completion_tokens');
  return {
    prompt_tokens:prompt, cached_input_tokens:cached, completion_tokens:completion,total_tokens:sum('total_tokens'),
    estimated_cost: sameIdentity(model,legacy) && prompt !== null && cached !== null && completion !== null
      ? ((prompt-cached)*2 + cached*0.1 + completion*10)/1_000_000 : null,
  };
}

function turnRecord(c:EvalCase, r:Receipt, pageText:string | null, model:Identity) {
  const usage = actualUsage(r.api_calls,model);
  const end = r.events.find(e => e.event_type === 'turn_end');
  if (r.response && (!end || r.events.filter(e => e.event_type === 'turn_end').length !== 1 ||
      end.session_id !== r.response.session_id || end.session_epoch !== r.response.session_epoch ||
      end.requirement_revision !== r.response.requirement_revision ||
      ('request_id' in r.response && end.request_id !== r.response.request_id))) throw new Error(c.id + ' 缺少与响应唯一匹配的终态 Trace');
  const trace:TraceEvent|null = end ? {...end, token_usage:{...end.token_usage as object, cached_input_tokens:usage.cached_input_tokens}, estimated_cost:usage.estimated_cost} : null;
  return {
    index:r.index+1, action:r.step.action, setup:r.index<c.setup_count,
    http_status:r.http_status,response:r.response,page_text:pageText,trace,api_calls:r.api_calls,
    token_usage:usage, latency_ms:trace?.latency_ms ?? null,wall_ms:r.wall_ms,error_code:r.error_code,
  };
}
type Turn = ReturnType<typeof turnRecord>;
interface Result {
  id:string; sheet:string; provider?:Identity['provider']; model:string; fingerprint:string; completed:boolean; model_source:'live_openai'|'live_ark';
  turns:Turn[]; planned_steps:number; not_executed:Array<{index:number;action:string;reason:string}>;
  pre_reset_setup_met:boolean|null;
}

function resultMatches(r:Result, model:Identity) {
  return r.model === model.model && r.model_source === 'live_'+model.provider &&
    (r.provider === model.provider || (r.provider === undefined && sameIdentity(model,legacy)));
}

function traceMatches(e:TraceEvent, model:Identity) {
  if (e.event_type !== 'turn_start' && e.event_type !== 'turn_end') return true;
  return e.model_name === model.model &&
    (e.model_provider === model.provider || (e.model_provider === undefined && sameIdentity(model,legacy)));
}

async function verifyResult(c:EvalCase,dir:string,model:Identity):Promise<Result | undefined> {
  const r = await readOptional<Result>(path.join(dir,'result.json'));
  if (!r) return undefined;
  const batch = path.basename(path.dirname(dir));
  const anon = hash(sessionId(batch,c.id,fingerprint(c))).slice(0,12);
  const message = c.id + ' 存档不完整或数据集不匹配；已阻止自动重复调用';
  if (r.id !== c.id || !r.completed || !resultMatches(r,model) ||
      r.fingerprint !== fingerprint(c) || r.planned_steps !== c.steps.length || !Array.isArray(r.turns) ||
      r.turns.length + r.not_executed.length !== c.steps.length || !r.turns.length) throw new Error(message);
  const lines = (await readFile(path.join(dir,'trace.jsonl'),'utf8')).trim().split('\n').filter(Boolean);
  const events = lines.map(line => JSON.parse(line) as TraceEvent);
  for (const [i,t] of r.turns.entries()) {
    if (t.index !== i+1 || t.action !== c.steps[i]!.action || !Array.isArray(t.api_calls)) throw new Error(message);
    if (t.response && (!t.page_text || t.response.session_id !== anon || t.trace?.model_name !== r.model ||
        events.filter(e=>e.event_type==='turn_end' && e.request_id===t.trace?.request_id && e.session_id===t.response?.session_id).length!==1)) throw new Error(message);
  }
  if (JSON.stringify(scrub(r))!==JSON.stringify(r) || events.some(e =>
    e.session_id !== anon || e.evaluation_case !== c.id || e.run_id !== batch+'-'+c.id || !traceMatches(e,model) || e.mock_llm ||
    (e.user_input_meta as Record<string,unknown> | undefined)?.raw_text_for_eval != null ||
    JSON.stringify(scrub(e)) !== JSON.stringify(e))) throw new Error(c.id+' 隐私审查失败');
  return r;
}

async function runCase(c:EvalCase, batch:string, model:Identity) {
  const dir = path.resolve('evidence/traces',batch,c.id);
  await mkdir(dir, {recursive:true});
  if (await verifyResult(c,dir,model)) { console.log(c.id+' 已有完整记录'); return; }
  const source = fingerprint(c);
  const sid = sessionId(batch,c.id,source);
  const events:TraceEvent[] = [];
  const deps = {...defaultDependencies(), store:new SessionStore(), trace:{write:async (e:TraceEvent[])=>{events.push(...e);}}};
  const view = new PageTextView();
  const turns:Turn[] = [], allEvents:TraceEvent[] = [];
  let stop = '';
  let resetSetup:boolean|null = null;
  const files:string[] = [];
  for (let index=0; index<c.steps.length; index++) {
    const step=c.steps[index]!;
    const current=deps.store.getOrCreate(sid);
    const request=requestFor(step,current);
    if (!request) { stop='所需商品批次或勾选对象未展示，页面无法发出该操作'; break; }
    if (c.id==='C099' && step.action==='reset') resetSetup = current.clarification_used===2 && current.current_batch_sku_ids.length>0;
    const prefix=path.join(dir,'.step-'+(index+1));
    const receiptFile=prefix+'.receipt.json', startedFile=prefix+'.started';
    files.push(receiptFile, startedFile);
    let receipt=await readOptional<Receipt>(receiptFile);
    if (receipt) {
      const receiptIdentity=receipt.provider === undefined && receipt.model === undefined ? legacy : receipt;
      const anon=hash(sid).slice(0,12);
      if (receipt.index!==index || receipt.fingerprint!==source || !sameIdentity(receiptIdentity,model) ||
          (receipt.response && receipt.response.session_id!==anon) ||
          receipt.events.some(e=>e.session_id!==anon || e.run_id!==batch+'-'+c.id || !traceMatches(e,model))) {
        throw new Error(c.id+' 恢复记录的用例、模型或会话不匹配');
      }
      restore(current,receipt.state);
    } else {
      // Durable intent BEFORE a billable call. A process lost between dispatch and
      // receipt leaves an ambiguous charge; never submit that request a second time.
      try { await writeFile(startedFile,JSON.stringify({...model,fingerprint:source}),{flag:'wx',mode:0o600}); }
      catch(e) { if ((e as NodeJS.ErrnoException).code==='EEXIST') throw new Error(c.id+' 第 '+(index+1)+' 轮已有在途或未确认的付费调用'); throw e; }
      events.length=0;
      receipt=await perform(c,index,request,deps,events,source,batch,model);
      await atomic(receiptFile, JSON.stringify(receipt));
    }
    const res=receipt.response;
    const pageText = !res ? null : request.action==='reset' ? view.reset() : view.apply(request,res as ChatTurnResponse);
    const record=scrub(turnRecord(c,receipt,pageText,model));
    turns.push(record);
    allEvents.push(...receipt.events.map(e => e.event_type==='turn_end' && record.trace ? record.trace : e));
    if (!res || res.response_kind==='execution_error') {stop='本轮执行异常，余下步骤未执行';break;}
  }
  const result:Result={
    id:c.id,sheet:c.sheet,...model,model_source:model.provider==='ark'?'live_ark':'live_openai',fingerprint:source,completed:true,turns,
    planned_steps:c.steps.length,pre_reset_setup_met:resetSetup,
    not_executed:c.steps.slice(turns.length).map((s,i)=>({index:turns.length+i+1,action:s.action,reason:stop})),
  };
  await atomic(path.join(dir,'trace.jsonl'),allEvents.map(e=>JSON.stringify(e)).join('\n')+'\n');
  await atomic(path.join(dir,'result.json'),JSON.stringify(result,null,2)+'\n');
  await verifyResult(c,dir,model);
  await Promise.all(files.map(f=>rm(f,{force:true})));
  console.log(c.id+' 已归档 '+turns.length+'/'+c.steps.length+' 轮，终态 '+(turns.at(-1)?.response?.response_kind??'未发布'));
}

// Bind a date to one provider/model before workers create any billable intent. A hard link
// publishes one complete manifest even if another process races to start the same date.
async function checkBatch(batch:string, model:Identity, pending:EvalCase[]) {
  const dir=path.resolve('evidence/traces',batch);
  const manifest=path.join(dir,'batch.json');
  if (pending.length) await mkdir(dir,{recursive:true});
  const mismatch=()=>new Error('该批次已属于另一供应商或模型。请按原配置续跑，或为新批次选择其他日期。');
  let entries;
  try { entries=await readdir(dir,{withFileTypes:true}); }
  catch (err) { if ((err as NodeJS.ErrnoException).code==='ENOENT') throw new Error('请先完成同日试跑'); throw err; }
  const stored=await readOptional<Identity>(manifest);
  if (stored !== undefined && !sameIdentity(identitySchema.parse(stored),model)) throw mismatch();
  const folders=entries.filter(e=>e.isDirectory() && /^C\d{3}$/.test(e.name));
  if (folders.length && !stored && !sameIdentity(model,legacy)) throw mismatch();
  const finished=new Set<string>();
  for (const folder of folders) {
    const caseDir=path.join(dir,folder.name);
    const result=await readOptional<Result>(path.join(caseDir,'result.json'));
    if (result) {
      if (!resultMatches(result,model)) throw mismatch();
      finished.add(folder.name);
    }
    // Old started files contained only a workbook SHA. Old receipts omitted both identity fields.
    for (const name of await readdir(caseDir)) {
      if (!/^\.step-\d+\.(?:started|receipt\.json)$/.test(name)) continue;
      let raw;
      try { raw=await readFile(path.join(caseDir,name),'utf8'); }
      catch (err) { if ((err as NodeJS.ErrnoException).code==='ENOENT') continue; throw err; }
      const record=/^[a-f0-9]{64}$/.test(raw) ? {} : JSON.parse(raw);
      const identity=record.provider===undefined && record.model===undefined ? legacy : record;
      if (!sameIdentity(identity,model)) throw mismatch();
    }
  }
  // Fully archived GPT runs remain byte-identical. A partial legacy run gains a manifest
  // only when this invocation is about to append more results.
  if (stored || !pending.some(c=>!finished.has(c.id))) return;
  const tmp=manifest+'.'+randomUUID()+'.tmp';
  await writeFile(tmp,JSON.stringify(model)+'\n',{flag:'wx',mode:0o600});
  try {
    try { await link(tmp,manifest); }
    catch (err) { if ((err as NodeJS.ErrnoException).code!=='EEXIST') throw err; }
    const actual=await readOptional<Identity>(manifest);
    if (!sameIdentity(identitySchema.parse(actual),model)) throw mismatch();
  } finally { await rm(tmp,{force:true}); }
}

export async function main(args:string[]) {
  const { values, tokens } = parseArgs({ args, tokens:true, options:{
    pilot:{type:'boolean'}, all:{type:'boolean'}, 'core-repeat':{type:'string'}, date:{type:'string'},
  } });
  const repeat = values['core-repeat'];
  if ([values.all,values.pilot,repeat !== undefined].filter(Boolean).length !== 1 || tokens.length !== Object.keys(values).length ||
      (repeat !== undefined && !['2','3'].includes(repeat))) {
    throw new Error('请选择 --pilot、--all 或 --core-repeat 2|3，可附加一次 --date YYYY-MM-DD');
  }
  const date = values.date ?? new Intl.DateTimeFormat('sv-SE', {
    timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
  }).format(new Date());
  if (!z.string().date().safeParse(date).success) throw new Error('--date 需要有效的 YYYY-MM-DD 日历日期');
  const base = 'eval-100-'+date.replaceAll('-','');
  const batch = repeat ? base+'-core'+repeat : base;
  loadEnvConfig(process.cwd());
  const env=getEnv();
  const model:Identity={provider:env.provider,model:env.model};
  if (!env.apiKey || env.TRACE_INCLUDE_RAW_USER_TEXT || scrub(model).model!==model.model) {
    throw new Error('评测需要当前供应商的服务端密钥、安全的模型标识和默认脱敏设置');
  }
  const cases=z.array(caseSchema).length(100).parse(JSON.parse(await readFile('tests/eval/dataset_v1_100.json','utf8')));
  if (cases.some((c,i)=>c.id!=='C'+String(i+1).padStart(3,'0'))) throw new Error('数据集编号不连续');
  const pilots=cases.filter(c=>PILOT.includes(c.id));
  const core = cases.filter(c=>c.core);
  if (core.length !== 30) throw new Error('数据集需包含 30 条核心用例');
  const queue = values.pilot ? pilots : repeat ? core : cases;
  if (!values.pilot) {
    // Only the initial pilot can start a fresh date. Repeats read the base pilot without modifying it.
    await checkBatch(base,model,[]);
    for (const c of pilots) {
      const r=await verifyResult(c,path.resolve('evidence/traces',base,c.id),model);
      const t=r?.turns[0];
      if (!t?.response || !t.trace || !t.page_text || !t.api_calls.length ||
          !t.api_calls.every(call=>call.prompt_tokens!==null && call.completion_tokens!==null &&
            (!sameIdentity(model,legacy) || call.cached_input_tokens!==null)))
        throw new Error('试跑用例 '+c.id+' 的真实终态、页面或计费分项尚未核实');
    }
  }
  await checkBatch(batch,model,queue);
  let next=0;
  const workers=await Promise.allSettled(Array.from({length:3},async()=>{
    while(next<queue.length) {
      try { await runCase(queue[next++]!,batch,model); }
      catch (error) { next=queue.length; throw error; }
    }
  }));
  const failed=workers.find(w=>w.status==='rejected');
  if (failed?.status==='rejected') throw failed.reason;
}

if (require.main===module) main(process.argv.slice(2)).catch(err=>{
  console.error(err instanceof SyntaxError || err instanceof z.ZodError ? '评测配置或归档格式无效' :
    err instanceof Error ? scrub(err.message) : '评测运行器未完成');
  process.exitCode=1;
});
