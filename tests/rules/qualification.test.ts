import { expect, it } from 'vitest';
import type { BudgetConstraint } from '@/lib/types';
import { formatDisplayName, formatStorage } from '@/lib/formatters';
import { evaluateCatalogQualification } from '@/rules/qualification';
import { evaluateHardConstraints, normalizeStorageGb } from '@/rules/hard-constraints';
import { evaluateSingleGameSuitability } from '@/rules/game-suitability';
import { rankQualifiedCandidates, sliceNextBatch } from '@/rules/ranking';
import { games, max, needs, product, products, productsById, tiers } from './fixtures';

const target = (cny: number): BudgetConstraint => ({ kind: 'target', target_cny: cny, accepted_over_target: false });
const interval = product('2164760');
it('T-L1-01/02 U05/U09/U10 ranks all eight and slices 3/3/2 without a GPU tiebreak or side effects', () => {
  const req = needs();
  req.hardware.min_ram_gb = 16;
  const q = evaluateCatalogQualification(products, req, tiers, games);
  const ranked = rankQualifiedCandidates(q.qualifiedSkuIds, productsById, q.evaluations, req);
  const batches = [['2137392', '2137416', '2139966'], ['2139965', '2128706', '2128664'], ['2130961', '2066357']];
  expect(ranked).toEqual(batches.flat().map(id => 'ZOL-' + id));
  const shown: string[] = [];
  batches.forEach((ids, i) => {
    const batch = sliceNextBatch(ranked, shown);
    expect(batch).toEqual({ batchIndex: i + 1, hasMore: i < 2, batchSkuIds: ids.map(id => 'ZOL-' + id) });
    expect(shown).toHaveLength(i * 3);
    shown.push(...batch.batchSkuIds);
  });
  expect(sliceNextBatch(ranked, shown).batchSkuIds).toEqual([]);
  expect(Object.values(q.evaluations).filter(e => e.hard_eval.overall !== 'PASS')
    .every(e => e.required_game_evals === null && e.optional_game_evals === null)).toBe(true);
});

it('T-L1-03 U01/U02 handles exact hard bounds, target crossings and optional hard floors', () => {
  const test = (b: BudgetConstraint) => evaluateHardConstraints(interval, needs(b));
  expect([12000, 12499, 11898].map(n => test(max(n)).budget_status)).toEqual(['UNKNOWN', 'PASS', 'FAIL']);
  expect(test({ kind: 'hard_min', min_cny: 12000 }).budget_status).toBe('UNKNOWN');
  expect(test({ kind: 'hard_min', min_cny: 11899 }).budget_status).toBe('PASS');
  expect(test({ kind: 'hard_min', min_cny: 12500 }).budget_status).toBe('FAIL');
  expect(test(target(12000))).toMatchObject({ budget_status: 'PASS', budget_band: 'crossing_target' });
  expect(test({ kind: 'target_with_hard_max', target_cny: 10000, hard_max_cny: 12500, hard_min_cny: null }))
    .toMatchObject({ budget_status: 'PASS', budget_band: 'over_target_within_hard_max', price_note: expect.stringContaining('2,499') });
  const b: BudgetConstraint = { kind: 'preferred_range', low_cny: 7000, high_cny: 10000, hard_min_cny: null, accepted_over_target: false };
  expect(evaluateHardConstraints(product('2066357'), needs(b)).budget_band).toBe('within_target');
  expect(evaluateHardConstraints(product('2066357'), needs({ ...b, hard_min_cny: 7000 })).overall).toBe('FAIL');
});

it.each([[null, 11000], [0, 100], [12500, 12000], [1000, null], [NaN, 1000]])(
  'U03 treats malformed price %s .. %s as unknown', (low, high) => {
    const sku = { ...interval, price: { ...interval.price, price_min_cny: low, price_max_cny: high } };
    expect(evaluateHardConstraints(sku, needs()).budget_status).toBe('UNKNOWN');
  });

it('T-L1-05/06 U05/U07 distinguishes an unknown Windows bitness from an impossible price', () => {
  const q = evaluateCatalogQualification(products, needs(max(5000), 'GAME-02'), tiers, games);
  expect(q).toMatchObject({ qualifiedSkuIds: [], unknownCandidateSkuIds: ['ZOL-1295682'], zeroCandidateCategory: 'insufficient_evidence' });
  const thinkPad = product('1295682');
  expect(thinkPad.specs).toMatchObject({ os_family: 'windows_10', os_64bit: null });
  for (const key of ['GAME-02:min', 'GAME-02:rec']) {
    expect(evaluateSingleGameSuitability(thinkPad, tiers.get(key)!)).toMatchObject({
      overall: 'UNKNOWN', fail_dimensions: [], unknown_dimensions: ['os'],
      dimensions: { os: { status: 'UNKNOWN', reason: '已标注 Windows 10，仅无法确认系统是否为 64 位' } },
    });
  }
  expect(evaluateCatalogQualification(products, needs(max(4000), 'GAME-04'), tiers, games))
    .toMatchObject({ qualifiedSkuIds: [], unknownCandidateSkuIds: [], zeroCandidateCategory: 'no_match' });
});

it.each([
  ['other', true, '无法确认 Windows 版本'],
  ['other', null, '无法确认 Windows 版本及系统是否为 64 位'],
  ['windows_11', null, '已标注 Windows 11，仅无法确认系统是否为 64 位'],
] as const)('C053/C054/C056 按证据解释系统未知项（%s，64 位为 %s）', (family, bitness, reason) => {
  const sku = product('1295682');
  const specs = { ...sku.specs, os_raw: family === 'windows_11' ? 'Windows 11' : null, os_family: family, os_64bit: bitness };
  expect(evaluateSingleGameSuitability({ ...sku, specs }, tiers.get('GAME-02:min')!).dimensions.os)
    .toEqual({ status: 'UNKNOWN', reason });
});

it('T-L1-07 U02 blocks target overrun pending consent and preserves all possible candidates', () => {
  const req = needs(target(5500), 'GAME-04');
  const q = evaluateCatalogQualification(products, req, tiers, games);
  expect(q.qualifiedSkuIds).toHaveLength(13);
  expect(q.autoPendingConfirmations).toMatchObject([{ id: 'auto_over_target_budget', blocking_r01: true,
    type: 'over_target_budget', metadata: { min_qualified_price_cny: 5788, target_budget_cny: 5500 } }]);
  req.budget = { kind: 'target', target_cny: 5500, accepted_over_target: true };
  expect(evaluateCatalogQualification(products, req, tiers, games).autoPendingConfirmations).toEqual([]);
});

it('T-L1-08 U04/U10 sorts lightweight first, unknown last and preserves original values', () => {
  const req = needs();
  req.soft_preferences = [{ key: 'lighter_weight', raw_text: '更轻', priority: 1 }];
  const q = evaluateCatalogQualification(products, req, tiers, games);
  const sku = product('2130961');
  expect(sku.specs).toMatchObject({ weight_kg: 1.2, refresh_hz: 165 });
  expect(rankQualifiedCandidates(q.qualifiedSkuIds, productsById, q.evaluations, req)[0]).toBe(sku.sku_id);
  const copy = new Map(productsById).set(sku.sku_id, { ...sku, specs: { ...sku.specs, weight_kg: null } });
  expect(rankQualifiedCandidates(q.qualifiedSkuIds, copy, q.evaluations, req).at(-1)).toBe(sku.sku_id);
  req.hardware.max_weight_kg = 2;
  expect(evaluateHardConstraints(product('1992889'), req).dimensions.weight?.status).toBe('UNKNOWN');
  req.hardware.min_storage_gb = 1000;
  expect(evaluateHardConstraints(sku, req).dimensions.storage?.status).toBe('PASS');
});

it.each([
  [null, null], [256, 256], [512, 512], [750, 750], [1000, 1000],
  [1024, 1000], [1500, 1500], [1536, 1500], [2000, 2000], [2048, 2000], [4096, 4000],
])('U04 normalizes parsed storage %s to %s catalog GB', (parsed, expected) => {
  expect(normalizeStorageGb(parsed)).toBe(expected);
});

it('U09 skips CPU for a whole equal-priority group if any member lacks its score', () => {
  const req = needs();
  const q = evaluateCatalogQualification(products, req, tiers, games);
  const sku = product('2137392');
  const copy = new Map(productsById).set(sku.sku_id, { ...sku, benchmarks: { ...sku.benchmarks, cpu_mark: null } });
  const sorted = rankQualifiedCandidates(q.qualifiedSkuIds, copy, q.evaluations, req);
  expect(sorted).toEqual([...q.qualifiedSkuIds].sort((a, b) => copy.get(a)!.price.price_max_cny! - copy.get(b)!.price.price_max_cny!
    || copy.get(a)!.catalog_order - copy.get(b)!.catalog_order));
});

it('T-L1-09 U04/U05/U06/U07/U08 uses all eight sets of six thresholds and audited evidence', () => {
  for (const t of tiers.values()) {
    const checks = products.map(p => evaluateSingleGameSuitability(p, t));
    expect(checks.filter(c => c.overall === 'PASS')).toHaveLength(13);
    for (const c of checks) expect(Object.keys(c.dimensions)).toHaveLength(6);
    for (const p of products.filter(p => !p.specs.is_dgpu)) expect(evaluateSingleGameSuitability(p, t).dimensions.gpu.status).toBe('FAIL');
  }
  const sku = product('2137392');
  expect(sku.benchmarks).toMatchObject({ cpu_mark: 49385, cpu_benchmark_source: 'passmark_desktop_20261125' });
  const gen = tiers.get('GAME-03:support')!;
  expect(gen.requirements.vram_gb_min).toBeNull();
  expect(evaluateSingleGameSuitability({ ...sku, specs: { ...sku.specs, vram_gb: null } }, gen)).toMatchObject({
    overall: 'PASS', unknown_dimensions: [], dimensions: { os: { status: 'PASS' }, vram: { status: 'PASS' } },
  });
  expect(tiers.get('GAME-04:min')!.requirements.vram_gb_min).toBe(6);
  for (const item of [product('2173486'), product('2173891'), { ...sku, benchmarks: { ...sku.benchmarks, cpu_mark: null } }]) {
    expect(evaluateSingleGameSuitability(item, gen).dimensions.cpu.status).toBe('UNKNOWN');
  }
  expect(formatStorage(1000)).toBe('1TB');
  expect(formatStorage(512)).toBe('512GB');
  expect(formatDisplayName(product('2137416'))).toBe(product('2137416').model_name);
});

it('keeps optional checks descriptive while every required game must have a supported, verified tier', () => {
  const req = needs();
  req.games.push({ ...req.games[0]!, game_id: null, raw_game_name: '范围外游戏', necessity: 'optional' });
  expect(evaluateCatalogQualification(products, req, tiers, games).qualifiedSkuIds).toHaveLength(8);
  req.games[1]!.necessity = 'required';
  expect(evaluateCatalogQualification(products, req, tiers, games).qualifiedSkuIds).toEqual([]);
  req.games = [{ ...req.games[0]!, tier_supported: false }];
  expect(evaluateCatalogQualification(products, req, tiers, games).qualifiedSkuIds).toEqual([]);
  req.games = needs().games;
  expect(evaluateCatalogQualification(products, req, new Map(), games).qualifiedSkuIds).toEqual([]);
});
