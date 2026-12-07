import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { main } from '../eval/run-live';

vi.mock('@next/env', () => ({loadEnvConfig: () => ({})}));

const repo = process.cwd();
const pilots = ['C001','C051','C053'];
const args = ['--pilot','--date','2026-12-02'];
const base = 'evidence/traces/eval-100-20261202';
const fixtureKey = 'offline-ark-run-credential';
const inactiveKey = 'offline-openai-run-credential';
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(),'eval-provider-test-'));
  process.chdir(dir);
  // Vitest's classic JSX transform reads React globally; the actual eval CLI uses automatic JSX.
  vi.stubGlobal('React',React);
  vi.stubEnv('MODEL_PROVIDER','ark');
  vi.stubEnv('ARK_API_KEY',fixtureKey);
  vi.stubEnv('OPENAI_API_KEY',inactiveKey);
  vi.stubEnv('OPENAI_MODEL','gpt-6.2-sol');
  vi.stubEnv('TRACE_INCLUDE_RAW_USER_TEXT','false');
  await mkdir('tests/eval',{recursive:true});
  await copyFile(path.join(repo,'tests/eval/dataset_v1_100.json'),'tests/eval/dataset_v1_100.json');
});
afterEach(async () => {
  process.chdir(repo);
  await rm(dir,{recursive:true,force:true});
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  ['ark','deepseek-v4-1-flash-economy-261017'], ['openai','offline-compatible-model'],
])('binds a fresh date to %s/%s, scrubs both credentials and resumes without repeating SDK calls', async (provider,model) => {
  vi.stubEnv('MODEL_PROVIDER',provider);
  vi.stubEnv('OPENAI_MODEL',model);
  vi.stubEnv('OPENAI_API_PROTOCOL','responses');
  const dataset = 'tests/eval/dataset_v1_100.json';
  const rows = JSON.parse(await readFile(dataset,'utf8'));
  rows[0].steps[0].text += ' '+fixtureKey+' '+inactiveKey;
  await writeFile(dataset,JSON.stringify(rows));
  // Empty output exercises the application's model error path through the actual SDK; usage is still metered.
  const fetch = vi.fn(async () => Response.json({object:'response',output:[],usage:{
    input_tokens:12,input_tokens_details:{cached_tokens:0},output_tokens:1,total_tokens:13,
  }}));
  vi.stubGlobal('fetch',fetch);
  await main(args);
  const count=fetch.mock.calls.length;
  expect(count).toBeGreaterThan(0);
  const manifest=JSON.parse(await readFile(base+'/batch.json','utf8'));
  expect(manifest).toEqual({provider,model});
  const text=await readFile(base+'/C001/result.json','utf8');
  expect(text).not.toContain(fixtureKey);
  expect(text).not.toContain(inactiveKey);
  const result=JSON.parse(text);
  expect(result).toMatchObject({...manifest,model_source:'live_'+provider});
  expect(result.turns[0].trace).toMatchObject({model_name:manifest.model,model_provider:provider});
  expect(result.turns[0].token_usage.prompt_tokens).toBeGreaterThan(0);
  expect(result.turns[0].token_usage.estimated_cost).toBeNull();
  await main(args);
  vi.stubEnv('MODEL_PROVIDER','openai');
  vi.stubEnv('OPENAI_MODEL','gpt-6.2-sol');
  await expect(main(args)).rejects.toThrow(/属于另一供应商或模型/);
  expect(fetch).toHaveBeenCalledTimes(count);
});

it('preserves historical unmarked GPT results and rejects an Ark resume before billing', async () => {
  const fetch=vi.fn(() => {throw new Error('unexpected SDK request');});
  vi.stubGlobal('fetch',fetch);
  for (const id of pilots) {
    await mkdir(base+'/'+id,{recursive:true});
    for (const name of ['result.json','trace.jsonl']) {
      const item=path.join(base,id,name);
      await copyFile(path.join(repo,item),item);
    }
  }
  vi.stubEnv('MODEL_PROVIDER','openai');
  await main(args);
  await expect(readFile(base+'/batch.json')).rejects.toMatchObject({code:'ENOENT'});
  const resultPath=base+'/C001/result.json';
  const pilot=JSON.parse(await readFile(resultPath,'utf8'));
  pilot.turns[0].api_calls[0].cached_input_tokens=null;
  await writeFile(resultPath,JSON.stringify(pilot));
  await expect(main(['--all','--date','2026-12-02'])).rejects.toThrow(/计费分项/);
  vi.stubEnv('MODEL_PROVIDER','ark');
  await expect(main(args)).rejects.toThrow(/属于另一供应商或模型/);
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['started','receipt.json'])('rejects a foreign pending %s before processing a different case', async extension => {
  const fetch=vi.fn(() => {throw new Error('unexpected SDK request');});
  vi.stubGlobal('fetch',fetch);
  await mkdir(base+'/C100',{recursive:true});
  const ark={provider:'ark',model:'deepseek-v4-1-flash-economy-261017'};
  await writeFile(base+'/batch.json',JSON.stringify(ark));
  await writeFile(base+'/C100/.step-1.'+extension,JSON.stringify({provider:'openai',model:'gpt-6.2-sol'}));
  await expect(main(args)).rejects.toThrow(/属于另一供应商或模型/);
  expect(fetch).not.toHaveBeenCalled();
});
