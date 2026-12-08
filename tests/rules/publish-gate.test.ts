import { expect, it } from 'vitest';
import type { ChatTurnResponse, ParsedTurnOutput } from '@/lib/types';
import { runPublishGate, safeConditionLabel, type GateInput } from '@/rules/publish-gate';
import { resolveNaturalLanguageCompare, validateUiCompare } from '@/rules/compare-validator';
import { evaluateCatalogQualification } from '@/rules/qualification';
import { buildConditionSummaryVM, buildComparisonTableVM, buildRecommendationBatchVM } from '@/rules/view-model';
import { games, needs, product, products, productsById, tiers } from './fixtures';

function proposal(): GateInput {
  const req = needs();
  const q = evaluateCatalogQualification(products, req, tiers, games);
  const ids = ['ZOL-2137392', 'ZOL-2137416', 'ZOL-2139966'];
  const batch = buildRecommendationBatchVM({ batchSkuIds: ids, batchIndex: 1, totalQualifiedCount: 8, hasMore: true,
    productsById, evaluations: q.evaluations, req, cardCopies: ids.map(sku_id => ({ sku_id, highlights: ['满足当前游戏配置要求。'], limitations: [] })) });
  const response: ChatTurnResponse = {
    request_id: 'test', session_id: 'test', session_epoch: 1, requirement_revision: 1, ui_badge: 'idle', response_kind: 'recommendation',
    assistant_text: null, recommendation_batch: batch, comparison_table: null, execution_error: null, unable_to_recommend: null,
    condition_summary: buildConditionSummaryVM(req, false), preserve_current_batch: false,
    price_disclaimer: { visible: true, captured_at: '2026-11-05', text: '历史参考价（2026-11-05 采集）' },
  };
  return { response, expectedSkuIds: ids, copySkuIds: ids, products, expectedPriceDate: '2026-11-05',
    session: { evaluations: q.evaluations, pending_confirmations: [], requirements: req, current_batch_sku_ids: [], shown_sku_ids: [],
      clarification_used: 0, awaiting_clarification: null, ranked_qualified_sku_ids: ids } };
}

function rejected(input: GateInput, stage: string, code: string) {
  const result = runPublishGate(input);
  expect(result.passed).toBe(false);
  expect(result.violations).toContainEqual({ stage, code, message: expect.any(String) });
}

it('T-L1-10 U11 C1 checks qualification, revision, current batch, exclusion history and confirmation', () => {
  const ok = proposal();
  expect(runPublishGate(ok)).toEqual({ passed: true, violations: [] });
  for (const status of ['FAIL', 'UNKNOWN'] as const) {
    const input = proposal();
    input.session.evaluations[input.expectedSkuIds[0]!]!.overall_status = status;
    rejected(input, 'C1', 'INELIGIBLE_BATCH');
  }
  const input = proposal();
  input.session.evaluations[input.expectedSkuIds[0]!]!.evaluated_at_revision = 0;
  rejected(input, 'C1', 'INELIGIBLE_BATCH');
  ok.session.shown_sku_ids.push(ok.expectedSkuIds[0]!);
  rejected(ok, 'C1', 'INELIGIBLE_BATCH');
  for (const type of ['over_target_budget', 'experience_scope', 'unsupported_tier'] as const) {
    const example = proposal();
    example.session.pending_confirmations = [{ id: 't', type, summary: '待确认', blocking_r01: true }];
    rejected(example, 'C1', 'PENDING_CONFIRMATION');
  }
});

it('T-L1-10 U11 C2 rejects missing or duplicate copies and changed program facts', () => {
  const input = proposal();
  rejected({ ...input, copySkuIds: input.expectedSkuIds.slice(1) }, 'C2', 'COPY_SKU_MISMATCH');
  rejected({ ...input, copySkuIds: [...input.expectedSkuIds.slice(1), input.expectedSkuIds[1]!] }, 'C2', 'COPY_SKU_MISMATCH');
  input.response.recommendation_batch!.cards[0]!.price_label = '¥1';
  rejected(input, 'C2', 'FACT_MISMATCH');
});

it('T-L1-10 U12 C3 checks the batch notice and price disclosure', () => {
  const input = proposal();
  input.response.recommendation_batch!.batch_header_summary = '共 8 款符合条件';
  rejected(input, 'C3', 'MISSING_BATCH_NOTICE');
  input.response.price_disclaimer.visible = false;
  rejected(input, 'C3', 'MISSING_PRICE_DISCLAIMER');
});

it.each([false, true])('C3 uses the catalog capture date for the footer (products cached: %s)', hasProducts => {
  const input = proposal();
  input.products = hasProducts ? products : [];
  input.response.response_kind = 'qa_answer';
  input.response.recommendation_batch = null;
  input.expectedPriceDate = '2028-07-14';
  const footer = input.response.price_disclaimer;
  footer.captured_at = input.expectedPriceDate;
  footer.text = '历史参考价（2028-07-14 采集）';
  expect(runPublishGate(input).passed).toBe(true);
  footer.captured_at = '2026-11-05';
  rejected(input, 'C3', 'MISSING_PRICE_DISCLAIMER');
  footer.captured_at = input.expectedPriceDate;
  footer.text = '历史参考价（2026-11-05 采集）';
  rejected(input, 'C3', 'MISSING_PRICE_DISCLAIMER');
  input.expectedPriceDate = '';
  footer.captured_at = '';
  rejected(input, 'C3', 'MISSING_PRICE_DISCLAIMER');
});

it.each([
  ['PASS', 'INTERNAL_CODE'], ['UNKNOWN', 'INTERNAL_CODE'], ['R02', 'INTERNAL_CODE'], ['R01', 'INTERNAL_CODE'],
  ['ZOL-2137392', 'INTERNAL_CODE'], ['cpu_mark', 'INTERNAL_BENCHMARK_FIELD'],
  ['https://example.org', 'UNREQUESTED_URL'], ['Apple A18 Pro (MacBook Neo)', 'BACKEND_MAPPING_NAME_LEAK'],
  ['OPENAI_API_KEY', 'SECRET_OR_STACK'], ['ARK_API_KEY', 'SECRET_OR_STACK'], ['Error: at dispatcher', 'SECRET_OR_STACK'],
  ['at handleTurn (handler.ts:9:2)', 'SECRET_OR_STACK'], ['reasoning_content', 'SECRET_OR_STACK'],
])('T-L1-10 U12 C4 rejects %s', (text, code) => {
  const input = proposal();
  input.response.recommendation_batch!.cards[0]!.highlights = [text];
  rejected(input, 'C4', code);
});

it('C4 allows requested URLs only when they match the verified source', () => {
  const input = proposal();
  input.response.recommendation_batch = null;
  input.response.response_kind = 'qa_answer';
  const url = product('2137392').sources[0]!.source_url;
  input.response.assistant_text = '参数来源：' + url + '。';
  rejected(input, 'C4', 'UNREQUESTED_URL');
  input.allowUrls = true;
  expect(runPublishGate(input).passed).toBe(true);
  input.response.assistant_text = url + '/unknown';
  rejected(input, 'C4', 'UNREQUESTED_URL');
});

it.each([null, '', '  \n '])('C4 rejects an empty clarification (%j)', text => {
  const input = waitingOnGame(1);
  input.response.assistant_text = text;
  rejected(input, 'C4', 'EMPTY_CLARIFICATION');
});

it('C4 accepts nonempty clarifications regardless of punctuation or the number of questions', () => {
  const input = waitingOnGame(1);
  input.response.assistant_text = '主要玩什么？另外预算多少？';
  expect(runPublishGate(input)).toEqual({ passed: true, violations: [] });
});

it('T-L1-04 U03/E18 outputs conditional price verbatim, scores only in comparisons, optional display rows', () => {
  const req = needs();
  req.mentioned_attributes = { weight: true, screen: false };
  const ids = ['ZOL-2121879', 'ZOL-2173486'];
  const common = { productsById, evaluations: {}, req };
  const card = buildRecommendationBatchVM({ ...common, batchSkuIds: ids, batchIndex: 1, totalQualifiedCount: 2,
    hasMore: false, cardCopies: [] }).cards[0]!;
  expect(card.price_condition_note).toBe('北京 星辰灰6099，极光绿/月光白6299');
  expect(card.specs.weight).toBeDefined();
  expect(card.specs.screen).toBeUndefined();
  const table = buildComparisonTableVM({ ...common, skuIds: ids, comparisonCopies: ids.map(sku_id => ({ sku_id, selection_advice: '结合预算选择', drawbacks: '—' })) });
  expect(table.rows.find(r => r.key === 'price')!.values[0]).toContain(card.price_condition_note);
  expect(table.rows.find(r => r.key === 'cpu')!.values[1]).toContain('暂无法比较');
  expect(table.rows.at(-1)?.key).toBe('selection_advice');
  expect(table.rows.map(r => r.key)).not.toContain('game_suitability');
  expect(table.footer_note).toBe('性能分越高综合性能越强，仅供参考；配置达标不代表实际画质与帧率表现。');
});

it('validates UI and natural-language comparison targets including mixed or stale references', () => {
  const ids = proposal().expectedSkuIds;
  const ref: ParsedTurnOutput['target_reference'] = { scope: 'batch_indices', batch_indices_1based: [1, 2], mentioned_model_names: [],
    followup_game_id: null, followup_tier_id: null, followup_game_name: null };
  expect(validateUiCompare([ids[0]!, ids[0]!], ids).kind).toBe('invalid_count');
  expect(resolveNaturalLanguageCompare(ref, ids, productsById)).toEqual({ kind: 'valid_compare', sku_ids: ids.slice(0, 2) });
  expect(resolveNaturalLanguageCompare({ ...ref, scope: 'all_current_batch' }, ids.slice(0, 1), productsById)).toEqual({ kind: 'single_sku_fallback', sku_id: ids[0] });
  expect(resolveNaturalLanguageCompare({ ...ref, mentioned_model_names: ['ROG 25999'] }, ids, productsById).kind).toBe('out_of_batch_rejected');
});


it('B01/B02 also rejects a model-supplied out-of-batch SKU before publication', () => {
  const input = proposal();
  input.copySkuIds = [...input.expectedSkuIds.slice(1), 'ZOL-2122122'];
  rejected(input, 'C1', 'INELIGIBLE_BATCH');
});

it('B02/C4 checks extracted labels and permits official model strings containing mapping substrings', () => {
  const input = proposal();
  const sku = product('2137416');
  input.response.recommendation_batch!.cards[0]!.highlights = [sku.specs.gpu_model + '，' + sku.specs.cpu_model];
  expect(runPublishGate(input).passed).toBe(true);
  input.response.condition_summary.required_games.push('UNKNOWN');
  rejected(input, 'C4', 'INTERNAL_CODE');
  input.session.requirements.games[0] = { ...input.session.requirements.games[0]!, game_id: null, raw_game_name: 'OPENAI_API_KEY' };
  input.session.requirements.soft_preferences.push({ raw_text: 'R01', key: 'lower_price', priority: 1 });
  const summary = buildConditionSummaryVM(input.session.requirements, false);
  expect(JSON.stringify(summary)).not.toMatch(/OPENAI_API_KEY|R01/);
});

it.each(['qa_answer', 'unable_to_recommend'] as const)('C1 does not scan %s text for questions after three clarifications', kind => {
  const input = proposal();
  input.session.clarification_used = 3;
  input.response.recommendation_batch = null;
  input.response.response_kind = kind;
  const text = '能否告诉我你的预算？';
  if (kind === 'qa_answer') {
    input.response.assistant_text = text;
  } else {
    input.response.unable_to_recommend = {
      reason_category: 'clarification_exhausted', title: '必要信息不足', explanation: '尚未确认游戏需求。', next_steps: [text],
    };
  }
  expect(runPublishGate(input)).toEqual({ passed: true, violations: [] });
});

function waitingOnGame(used: number): GateInput {
  const input = proposal();
  input.response.response_kind = 'clarification';
  input.response.ui_badge = 'waiting_user';
  input.response.recommendation_batch = null;
  input.response.assistant_text = '我们按已收录配置核验。你主要想玩哪款游戏？';
  input.session.clarification_used = used;
  input.session.awaiting_clarification = 'missing_game';
  input.session.pending_confirmations = [{ id: 'game', type: 'missing_game', summary: '尚未指定游戏', blocking_r01: true }];
  return input;
}

it.each([1, 2, 3])('C1 allows continuation of the same outstanding question after %i charged questions', used => {
  const input = waitingOnGame(used);
  expect(runPublishGate({ ...input, consumeClarification: false }).passed).toBe(true);
  if (used === 3) {
    rejected(input, 'C1', 'CLARIFICATION_LIMIT');
    rejected({ ...input, consumeClarification: true }, 'C1', 'CLARIFICATION_LIMIT');
  }
});

it.each([1, 3])('C1 rejects free continuation after the wait ended or the blocking gap changed at count %i', used => {
  const input = { ...waitingOnGame(used), consumeClarification: false };
  input.session.awaiting_clarification = null; // A successful R02 closes the outstanding question.
  rejected(input, 'C1', 'INVALID_CLARIFICATION_CONTINUATION');
  input.session.awaiting_clarification = 'over_target_budget';
  rejected(input, 'C1', 'INVALID_CLARIFICATION_CONTINUATION');
  input.session.awaiting_clarification = 'missing_game';
  input.session.pending_confirmations[0]!.blocking_r01 = false;
  rejected(input, 'C1', 'INVALID_CLARIFICATION_CONTINUATION');
});

it('a free continuation needs a previously charged question and remains subject to C4', () => {
  const input = { ...waitingOnGame(0), consumeClarification: false };
  rejected(input, 'C1', 'INVALID_CLARIFICATION_CONTINUATION');
  input.session.clarification_used = 3;
  input.response.ui_badge = 'idle';
  rejected(input, 'C1', 'INVALID_CLARIFICATION_CONTINUATION');
  input.response.ui_badge = 'waiting_user';
  input.response.assistant_text = ' ';
  rejected(input, 'C4', 'EMPTY_CLARIFICATION');
  input.response.assistant_text = 'PASS。主要玩什么？';
  rejected(input, 'C4', 'INTERNAL_CODE');
});

it('C1/C3/C4 verifies comparison membership, fixed footer and column count', () => {
  const input = proposal();
  input.session.current_batch_sku_ids = [...input.expectedSkuIds];
  input.response.recommendation_batch = null;
  input.response.response_kind = 'comparison';
  const table = buildComparisonTableVM({
    skuIds: input.expectedSkuIds, evaluations: input.session.evaluations, req: input.session.requirements, productsById,
    comparisonCopies: input.expectedSkuIds.map(sku_id => ({ sku_id, drawbacks: '—', selection_advice: '结合预算选择' })),
  });
  input.response.comparison_table = table;
  expect(runPublishGate(input).passed).toBe(true);
  Object.assign(table, {footer_note:'无'});
  rejected(input, 'C3', 'MISSING_COMPARISON_NOTE');
  input.session.current_batch_sku_ids.pop();
  rejected(input, 'C1', 'INVALID_COMPARE');
  table.columns.length = 1;
  rejected(input, 'C4', 'COLUMN_COUNT');
});

it('C3 checks condition-price disclosure and C4 caps cards at three', () => {
  const input = proposal();
  const batch = input.response.recommendation_batch!;
  const original = product('2137392');
  input.products = input.products.map(p => p === original ? {...p, price: {...p.price, price_conditions:'地区条件'}} : p);
  rejected(input, 'C3', 'MISSING_PRICE_CONDITION');
  batch.cards.push(batch.cards[0]!);
  rejected(input, 'C4', 'CARD_COUNT');
});

it.each([
  '不能核验是否能高画质稳 60 帧。你愿意只按最低配置筛选吗？',
  '此处只列历史参考价，无法核对实时成交价。',
])('C4 accepts price and frame-rate disclaimers: %s', text => {
  const input = waitingOnGame(1);
  input.response.assistant_text = text;
  expect(runPublishGate(input)).toEqual({ passed: true, violations: [] });
});

it.each([
  '其性能分见 PassMark 和 G3D 榜单。',
  '性价比极高，全市场最优。',
  '实时成交价为 7000 元，这款能保证60帧。',
])('C3/C4 leave semantic copy assessment to the prompt and offline evaluation: %s', text => {
  const input = proposal();
  input.response.recommendation_batch!.cards[0]!.highlights = [text];
  expect(runPublishGate(input)).toEqual({ passed: true, violations: [] });
});

it.each([
  'ZOL-2137392', 'g3d_mark', 'OPENAI_API_KEY', 'https://example.org',
])('filters technical leaks in condition labels: %s', text => {
  expect(safeConditionLabel(text, '已记录条件')).toBe('已记录条件');
});
