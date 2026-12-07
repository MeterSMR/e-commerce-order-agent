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

it('T-L1-10 U12 C3 checks single-card scores and price notices', () => {
  const input = proposal();
  input.response.recommendation_batch!.cards[0]!.limitations = ['性能分很高'];
  rejected(input, 'C3', 'CARD_SCORE');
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
  ['https://example.org', 'UNREQUESTED_URL'], ['实时价', 'PROHIBITED_MARKETING_OR_FPS'],
  ['稳 60 帧', 'PROHIBITED_MARKETING_OR_FPS'], ['保证60帧', 'PROHIBITED_MARKETING_OR_FPS'],
  ['全市场最优', 'PROHIBITED_MARKETING_OR_FPS'], ['Apple A18 Pro (MacBook Neo)', 'BACKEND_MAPPING_NAME_LEAK'],
  ['OPENAI_API_KEY', 'SECRET_OR_STACK'],
  ['ARK_API_KEY', 'SECRET_OR_STACK'],
])('T-L1-10 U12 C4 rejects %s', (text, code) => {
  const input = proposal();
  input.response.recommendation_batch!.cards[0]!.highlights = [text];
  rejected(input, 'C4', code);
});

it('C4 rejects multiple clarification questions and unverified requested URLs', () => {
  const input = proposal();
  input.response.recommendation_batch = null;
  input.response.response_kind = 'clarification';
  input.response.assistant_text = '玩什么？多少预算？';
  rejected(input, 'C4', 'BUNDLED_QUESTION');
  input.response.assistant_text = '主要玩哪个游戏？';
  input.session.clarification_used = 3;
  rejected(input, 'C1', 'CLARIFICATION_LIMIT');
  input.response.response_kind = 'qa_answer';
  input.allowUrls = true;
  const url = product('2137392').sources[0]!.source_url;
  input.response.assistant_text = '参数来源：' + url + '。';
  expect(runPublishGate(input).passed).toBe(true);
  input.response.assistant_text = url + '/unknown';
  rejected(input, 'C4', 'UNREQUESTED_URL');
});

function budgetClarification(text: string) {
  const input = proposal();
  input.session.pending_confirmations = [{ id: 'requirement_conflict', type: 'requirement_conflict',
    summary: '预算上限低于下限', blocking_r01: true }];
  Object.assign(input.response, { response_kind: 'clarification', ui_badge: 'waiting_user',
    recommendation_batch: null, assistant_text: text });
  return runPublishGate(input);
}

it.each([
  '预算上限 5,000 元，同时又希望 8,000 元以上，请问应以哪一个预算为准？',
  '您提到的 5,000 元上限以及 8,000 元下限存在冲突，请问以哪个为准？',
  '这些条件不能同时满足，以哪个为准？',
  '上限以及下限，以哪个为准？',
])('C030 C4 放行复述预算冲突后只问一个缺口：%s', text => {
  expect(budgetClarification(text)).toEqual({ passed: true, violations: [] });
});

const multipleMarks = { parts: ['多个问号', '合并为只带一个问号'], excludes: '追加发问' };
const extraQuestion = { parts: ['请删除', '追加发问词', '当前单个缺口'], excludes: '多个问号' };
it.each([
  ['请问以 5,000 为准吗？还是 8,000 以上？', multipleMarks],
  ['您预算以哪个为准，另外还玩别的游戏吗？', extraQuestion],
  ['预算上限是多少，顺便问下还玩什么游戏？', extraQuestion],
  ['预算按 5,000 元吗?另外还玩别的游戏吗？', multipleMarks],
] as const)('C030 C4 拒绝“%s”并说明怎样改为单问', (text, feedback) => {
  const gate = budgetClarification(text);
  expect(gate.passed).toBe(false);
  expect(gate.violations).toMatchObject([{ stage: 'C4', code: 'BUNDLED_QUESTION' }]);
  const message = gate.violations[0]!.message;
  for (const part of feedback.parts) expect(message).toContain(part);
  expect(message).not.toContain(feedback.excludes);
});

it('C030 C4 仍然拒绝空白的澄清', () => {
  expect(budgetClarification('  ')).toMatchObject({ passed: false, violations: [{ stage: 'C4', code: 'BUNDLED_QUESTION' }] });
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

it('C1 clarification cap also applies to a question disguised as a QA answer', () => {
  const input = proposal();
  input.session.clarification_used = 3;
  input.response.response_kind = 'qa_answer';
  input.response.recommendation_batch = null;
  input.response.assistant_text = '能否告诉我你的预算？';
  rejected(input, 'C1', 'CLARIFICATION_LIMIT');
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
  input.response.assistant_text = '主要玩什么？另外预算多少？';
  rejected(input, 'C4', 'BUNDLED_QUESTION');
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

function checkAssistantCopy(text: string, kind: 'qa_answer' | 'clarification' = 'qa_answer') {
  const input = proposal();
  input.response.recommendation_batch = null;
  input.response.response_kind = kind;
  input.response.assistant_text = text;
  return runPublishGate(input);
}

it.each([
  ['qa_answer', '不代表实时成交价。'],
  ['qa_answer', '配置达标不代表实测帧率或画质。'],
  ['qa_answer', '不保证画质或帧率。'],
  ['qa_answer', '不能保证稳定 240 帧。'],
  ['qa_answer', '不保证能稳定60 FPS。'],
  ['clarification', '240Hz 刷新率不等于稳定 240 帧。您接受按配置档位筛选吗？'],
] as const)('C038/C074 C4 放行直接否定效果或实时价格的 %s 文案：%s', (kind, text) => {
  expect(checkAssistantCopy(text, kind)).toEqual({ passed: true, violations: [] });
});

it.each([
  '这款能保证60帧。',
  '不代表实时价，但能稳 60 帧。',
  '不保证 4K，但高画质流畅。',
  '性价比极高。',
  '无法保证 4K 但能保证60帧。',
  '不代表实时成交价。这款能稳定 60 FPS。',
  '不是顶配也能稳60帧。',
  '并非不能保证60帧。',
  '不保证也稳60帧。',
  '不保证帧率，但性价比极高。',
  '并非全网最优。',
  '不能称为性能很强。',
])('C038/C074 C4 拦截肯定承诺及绝对营销：%s', text => {
  expect(checkAssistantCopy(text)).toMatchObject({ passed: false,
    violations: [{ stage: 'C4', code: 'PROHIBITED_MARKETING_OR_FPS' }] });
});

it('C038/C074 用户提供的条件标签仍保守过滤受限表述', () => {
  expect(safeConditionLabel('不代表实时成交价', '未核实的价格条件')).toBe('未核实的价格条件');
  expect(safeConditionLabel('这款能保证60帧', '未核实的性能条件')).toBe('未核实的性能条件');
  expect(safeConditionLabel('必须 240 帧以上', '未核实的性能条件')).toBe('未核实的性能条件');
});

it.each([
  '配置达标不代表实测帧率或画质。',
  '筛选只核验配置门槛，不保证画质、帧率或流畅度。',
  '仅核验配置是否达标，不保证画质或帧率。',
])('S04 C4 放行免责说明，仍拦截同一张卡片里的另一条帧率承诺：%s', disclaimer => {
  const input = proposal();
  input.response.recommendation_batch = null;
  input.response.response_kind = 'unable_to_recommend';
  input.response.unable_to_recommend = {
    reason_category: 'out_of_scope', title: '只能核验最低配置', explanation: '本地未收录该游戏的推荐配置。',
    next_steps: [disclaimer],
  };
  expect(runPublishGate(input).passed).toBe(true);
  input.response.unable_to_recommend.next_steps.push('这款能保证60帧。');
  rejected(input, 'C4', 'PROHIBITED_MARKETING_OR_FPS');
});
