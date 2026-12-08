import type { ChatTurnResponse, ProductItem, SessionState } from '@/lib/types';
import { validateUiCompare } from './compare-validator';
import { formatDisplayName, formatPrice, formatRam, formatStorage, formatGpu } from '@/lib/formatters';

export const comparisonFooter = '性能分越高综合性能越强，仅供参考；配置达标不代表实际画质与帧率表现。';

export interface PublishGateResult {
  passed: boolean;
  violations: Array<{ stage: 'C1' | 'C2' | 'C3' | 'C4'; code: string; message: string }>;
}

export const C4_BANNED_PATTERNS: Array<{ code: string; regex: RegExp; skipWhenAllowUrls?: boolean }> = [
  { code: 'INTERNAL_CODE', regex: /\b(PASS|FAIL|UNKNOWN|R0[1-4]|H0[1-9]|H1[0-2]|GAME-0[1-4]|ZOL-\d+)\b/i },
  { code: 'INTERNAL_BENCHMARK_FIELD', regex: /\b(cpu_mark|g3d_mark|cpu_matched_name|gpu_matched_name|pc114_laptop|passmark_desktop|desktop_dgpu|laptop_dgpu|requirement_revision|session_epoch)\b/i },
  { code: 'SECRET_OR_STACK', regex: /(sk-[a-zA-Z0-9_-]{10,}|(?:OPENAI|ARK)_API_KEY|Error:\s+at\s+)/ },
  { code: 'UNREQUESTED_URL', regex: /https?:\/\/\S+/i, skipWhenAllowUrls: true },
];

export function safeConditionLabel(label: string, fallback: string): string {
  return C4_BANNED_PATTERNS.some(({ regex }) => regex.test(label)) ? fallback : label;
}

export interface GateInput {
  response: ChatTurnResponse;
  session: Pick<SessionState, 'pending_confirmations' | 'evaluations' | 'requirements' | 'ranked_qualified_sku_ids' | 'shown_sku_ids' | 'current_batch_sku_ids' | 'clarification_used' | 'awaiting_clarification'>;
  expectedSkuIds: string[];
  expectedPriceDate: string;
  products: ProductItem[];
  allowUrls?: boolean;
  allowedSourceUrls?: string[];
  copySkuIds?: string[];
  consumeClarification?: boolean;
}

function sameMembers(actual: string[], expected: string[]) {
  return actual.length === expected.length && new Set(actual).size === actual.length && expected.every(id => actual.includes(id));
}

function modelTexts(res: ChatTurnResponse): string[] {
  const unable = res.unable_to_recommend;
  const cardText = res.recommendation_batch?.cards.flatMap(c => [...c.highlights, ...c.limitations]) ?? [];
  const compareText = res.comparison_table?.rows.filter(r => r.key === 'drawbacks' || r.key === 'selection_advice').flatMap(r => r.values) ?? [];
  const summary = res.condition_summary;
  const descriptions = [summary.budget_label ?? '', ...summary.required_games, ...summary.optional_games,
    ...summary.hardware_constraints, ...summary.soft_preferences, res.recommendation_batch?.change_notice ?? '',
    ...(res.recommendation_batch?.cards.map(c => c.game_suitability_note ?? '') ?? [])];
  return [...descriptions, res.assistant_text ?? '', ...cardText, ...compareText, ...(unable ? [unable.title, unable.explanation, ...unable.next_steps] : [])];
}

export function runPublishGate(input: GateInput): PublishGateResult {
  const { response: res, session, products, expectedSkuIds: expected } = input;
  const violations: PublishGateResult['violations'] = [];
  const fail = (stage: 'C1' | 'C2' | 'C3' | 'C4', code: string, message: string) => {
    if (!violations.some(v => v.code === code)) violations.push({ stage, code, message });
  };
  const batch = res.recommendation_batch;
  const table = res.comparison_table;
  const kind = res.response_kind;
  const recommending = kind === 'recommendation';
  const comparing = kind === 'comparison';
  const items = new Map(products.map(p => [p.sku_id, p]));

  if (recommending) {
    if (session.pending_confirmations.some(p => p.blocking_r01)) fail('C1', 'PENDING_CONFIRMATION', '存在阻断推荐的待确认事项');
    const ids = batch?.cards.map(c => c.sku_id) ?? [];
    const invalid = ids.some(id => {
      const e = session.evaluations[id];
      return !items.has(id) || e?.overall_status !== 'PASS' || e.evaluated_at_revision !== session.requirements.requirement_revision
        || !session.ranked_qualified_sku_ids.includes(id) || session.shown_sku_ids.includes(id);
    });
    if (invalid || input.copySkuIds?.some(id => !expected.includes(id)) || !sameMembers(ids, expected) || res.requirement_revision !== session.requirements.requirement_revision) {
      fail('C1', 'INELIGIBLE_BATCH', '推荐必须来自当前修订已核验且尚未展示的指定批次');
    }
  }
  if (comparing && (!table || validateUiCompare(table.sku_ids, session.current_batch_sku_ids).kind !== 'valid_compare'
    || !sameMembers(table.sku_ids, expected) || res.requirement_revision !== session.requirements.requirement_revision)) {
    fail('C1', 'INVALID_COMPARE', '对比限当前有效批次的指定机型');
  }
  if (input.consumeClarification === false) {
    const stillWaiting = session.pending_confirmations.some(gap => gap.blocking_r01 && gap.type === session.awaiting_clarification);
    if (kind !== 'clarification' || res.ui_badge !== 'waiting_user' || !stillWaiting
      || session.clarification_used < 1 || session.clarification_used > 3) {
      fail('C1', 'INVALID_CLARIFICATION_CONTINUATION', '只有仍在等待已发出的同一阻断缺口时，才可延续等待');
    }
  } else if (kind === 'clarification' && session.clarification_used >= 3) {
    fail('C1', 'CLARIFICATION_LIMIT', '澄清次数已用尽');
  }
  if ((recommending || comparing) && !sameMembers(input.copySkuIds ?? [], expected)) {
    fail('C2', 'COPY_SKU_MISMATCH', '文案须按指定机型各提供一份');
  }
  for (const card of batch?.cards ?? []) {
    const p = items.get(card.sku_id);
    if (!p || card.display_name !== formatDisplayName(p) || card.price_label !== formatPrice(p.price)
      || card.specs.cpu !== p.specs.cpu_model || card.specs.gpu_with_vram !== formatGpu(p.specs)
      || card.specs.ram !== formatRam(p.specs.ram_gb) || card.specs.storage !== formatStorage(p.specs.storage_gb)) {
      fail('C2', 'FACT_MISMATCH', '卡片事实须由核实目录直填');
    }
    if (!card.highlights.length || card.highlights.length > 2 || card.limitations.length > 2 ||
      [...card.highlights, ...card.limitations].some(v => !v.trim())) fail('C2', 'INVALID_CARD_COPY', '亮点和限制需为指定数量的非空短句');
    if (card.price_condition_note !== p?.price.price_conditions) fail('C3', 'MISSING_PRICE_CONDITION', '缺少原表条件价备注');
  }
  if (table && (!sameMembers(table.columns.map(c => c.sku_id), table.sku_ids)
    || table.rows.some(r => r.values.length !== table.columns.length)
    || !table.rows.find(r => r.key === 'selection_advice')?.values.every(v => v.trim()))) {
    fail('C2', 'INVALID_COMPARISON_COPY', '对比列和选择建议须逐款对应');
  }
  if (recommending && (!batch?.batch_header_summary.includes('帧率') || !batch.batch_header_summary.includes('项目'))) {
    fail('C3', 'MISSING_BATCH_NOTICE', '推荐批次缺少项目口径和效果提示');
  }
  if (comparing && table?.footer_note !== comparisonFooter) fail('C3', 'MISSING_COMPARISON_NOTE', '缺少对比表说明');
  if (kind !== 'reset_done' && (!res.price_disclaimer.visible || !input.expectedPriceDate
    || res.price_disclaimer.captured_at !== input.expectedPriceDate || !res.price_disclaimer.text.includes(input.expectedPriceDate))) {
    fail('C3', 'MISSING_PRICE_DISCLAIMER', '须披露参考价采集日期');
  }
  if (recommending && (!batch || batch.cards.length < 1 || batch.cards.length > 3)) fail('C4', 'CARD_COUNT', '每批仅限一至三款');
  if (comparing && (!table || table.columns.length < 2 || table.columns.length > 3)) fail('C4', 'COLUMN_COUNT', '每表仅限两至三款');
  if (kind === 'clarification' && !res.assistant_text?.trim()) {
    fail('C4', 'EMPTY_CLARIFICATION', '澄清问句不能为空');
  }
  const texts = modelTexts(res);
  const catalogNames = new Set(products.flatMap(p => [p.specs.cpu_model.toLowerCase(), p.specs.gpu_model.toLowerCase()]));
  const internalNames = [...new Set(products.flatMap(p => [p.benchmarks.cpu_matched_name, p.benchmarks.gpu_matched_name]))]
    .filter((v): v is string => v !== null && !catalogNames.has(v.toLowerCase()));
  // A full catalog name can legitimately contain the shorter internal mapping.
  const exemptions = internalNames.map(internal => ({
    name: internal.toLowerCase(), allowed: [...catalogNames].filter(n => n.includes(internal.toLowerCase())),
  }));
  const targetUrls = input.allowedSourceUrls ?? products.filter(p => expected.includes(p.sku_id)).flatMap(p => p.sources.map(s => s.source_url));
  for (const original of texts) {
    // Remove only explicitly requested, verified URLs before checking the remaining prose.
    let text = original;
    if (input.allowUrls) {
      text = text.replace(/https?:\/\/[^\s）)】\]。，；、！？"'<>]+/gi, url => targetUrls.includes(url) ? '' : url);
    }
    for (const { code, regex } of C4_BANNED_PATTERNS) {
      if (regex.test(text)) fail('C4', code, '用户文案包含受限表述：' + code);
    }
    if (/reasoning_content|chain.of.thought|隐藏思维链|^\s*at\s+\S+\s+\(.+:\d+:\d+\)/im.test(text)) fail('C4', 'SECRET_OR_STACK', '不可披露内部运行信息');
    for (const { name, allowed } of exemptions) {
      let candidate = text.toLowerCase();
      for (const catalog of allowed) candidate = candidate.replaceAll(catalog, '');
      if (candidate.includes(name)) fail('C4', 'BACKEND_MAPPING_NAME_LEAK', '请使用目录原始型号');
    }
  }
  return { passed: violations.length === 0, violations };
}
