import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { getConfig } from '@/agent/config';
import { SessionStore } from '@/agent/session-store';
import { handleAgentReset } from '@/agent/harness';
import type { TraceEvent } from '@/lib/trace';
import { archiveLiveTurn } from '../e2e/live-evidence';

const temporaryDirs: string[] = [];
afterEach(async () => {
  for (const dir of temporaryDirs.splice(0)) await rm(dir, {recursive: true, force: true});
});

async function resetFixture() {
  const dir = await mkdtemp(path.join(tmpdir(), 'laptop-trace-test-'));
  temporaryDirs.push(dir);
  const session = randomUUID();
  const events: TraceEvent[] = [];
  const response = await handleAgentReset({session_id:session,session_epoch:1}, {
    config:getConfig(), store:new SessionStore(),
    llm:{call: async () => { throw new Error('重开禁止模型调用'); }},
    trace:{write:async batch => { events.push(...batch); }},
  });
  if (!('response_kind' in response.body)) throw new Error('重开没有成功');
  // Keep all archive-format tests outside evidence/ so they cannot enter an evaluation report.
  const file = path.join(dir,events[0]!.run_id+'.jsonl');
  async function save() {
    await writeFile(file, events.map(e => JSON.stringify(e)).join('\n')+'\n');
  }
  const body = { ...response.body, response_kind:'reset_done' as const };
  return {dir, events, save, archive:() => archiveLiveTurn(dir,body,'reset_done',{caseId:'unit',repeat:1,date:'fixture'})};
}

it('按新 epoch 归档显式重开，与原 Trace 逐事件关联并保留零调用结果', async () => {
  const f = await resetFixture();
  await f.save();
  const end = await f.archive();
  expect(end).toMatchObject({entry_route:'reset',result_code:'RESET',session_epoch:2,llm_call_count:0,tool_call_count:0});
  const files = (await readdir(f.dir)).filter(name => name.startsWith('eval-'));
  expect(files).toHaveLength(1);
  const events = (await readFile(path.join(f.dir,files[0]!),'utf8')).trim().split('\n').map(line => JSON.parse(line));
  expect(events.map(e => e.event_type)).toEqual(['turn_start','turn_end']);
  expect(events[1]).toMatchObject({expected_response_kind:'reset_done',actual_response_kind:'reset_done',
    evaluation_case:'unit',evaluation_repeat:1,source_run_id:f.events[0]!.run_id, run_id:files[0]!.slice(0,-6)});
});

it.each([
  ['模拟轨迹', {mock_llm:true}], ['原始输入', {user_input_meta:{raw_text_for_eval:'synthetic'}}],
  ['隐藏推理字段', {reasoning_content:'synthetic'}],
])('拦下%s并保持归档目录干净', async (_label, patch) => {
  const f = await resetFixture();
  Object.assign(f.events[0]!, patch);
  await f.save();
  await expect(f.archive()).rejects.toThrow();
  expect((await readdir(f.dir)).filter(file=>file.startsWith('eval-'))).toEqual([]);
});
