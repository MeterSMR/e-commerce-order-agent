import 'server-only';
import { z } from 'zod';
import type { SessionState, UnableToRecommendVM } from '@/lib/types';
import { formatDisplayName } from '@/lib/formatters';
import { resolveNaturalLanguageCompare } from '@/rules/compare-validator';
import { sliceNextBatch } from '@/rules/ranking';
import {
  ActionSchemas, AskClarificationArgsSchema, CapabilityClarificationArgsSchema, QueryGameRulesArgsSchema, QueryProductsArgsSchema,
  SubmitReplyArgsSchema, type ActionName, type ParsedTurnOutput,
} from './schemas';
import { asksSources, buildWriteContext, makeResponse, productIndex, relevantRules, ruleStats, sourceUrls, type TurnRuntime } from './context-builder';
import { isRead, neededRules, prepareQuery, refreshQualification, ruleKey, runQueries, updateAdhoc } from './mode2-data';
import { batchDraft, compareDraft, publish, RejectedAction } from './publication';
import { availableGameTiers } from './requirement-reducer';

type ReplyKind = z.infer<typeof SubmitReplyArgsSchema>['reply_kind'] | 'clarification' | 'query';
type Reason = UnableToRecommendVM['reason_category'];
const capabilities = '本版本支持核验《英雄联盟》《无畏契约》《原神》和《黑神话：悟空》的已收录配置档位。';

type Intent = { kind: 'shopping' | 'comparison' | 'qa'; ids: string[]; hint: string; allowNamedCatalog?: boolean };
const normalizeName = (text: string) => text.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();

function resolveNamedProduct(session: SessionState, rawName: string): Intent {
  const name = normalizeName(rawName);
  if (!name) return { kind: 'qa', ids: [], hint: '请用户明确要核验的机型名称。' };
  const sku = /^zol-\d+$/.test(name) ? name.toUpperCase() : null;
  const notFound: Intent = { kind: 'qa', ids: [], hint: '本地 28 款笔记本目录未收录用户点名的具体机型。用户自报的参数未经核实，不能作为目录事实。' };
  const verified = '仅按命中的这一款具体配置及其核验结果作答。缺失的性能分说明暂无法比较，不借用同系列其他配置。';
  if (!session.catalog_loaded) {
    // A direct SKU lookup can be conclusive even when the catalog is only partially cached.
    if (sku && session.products.some(p => p.sku_id === sku)) return { kind: 'qa', ids: [sku], hint: verified };
    if (sku && session.confirmed_missing_keys.includes('sku:' + sku)) return notFound;
    return { kind: 'qa', ids: sku ? [sku] : [], allowNamedCatalog: true,
      hint: '先用 query_products 的 catalog_all 查询本地目录以定位机型。若还缺本次追问的游戏依据，同一步并行调用 query_game_rules。' };
  }

  const names = session.products.map(product => ({
    product, keys: [product.sku_id, product.model_name, formatDisplayName(product)].map(normalizeName),
  }));
  const exact = names.filter(({ keys }) => keys.includes(name));
  const matches = exact.length ? exact : names.filter(({ keys }) => keys.some(key => key.includes(name)));
  if (!matches.length) return notFound;
  if (matches.length === 1) return { kind: 'qa', ids: [matches[0]!.product.sku_id], hint: verified };
  const options = matches.map(({ product }) => formatDisplayName(product));
  return { kind: 'qa', ids: [], hint: '简称对应多款配置：' + options.join('；') + '。请用户明确具体配置，再核验；不可代选或混用参数。' };
}

function classify(rt: TurnRuntime, parsed: ParsedTurnOutput): Intent {
  const { session } = rt;
  const preserved = session.current_batch_sku_ids.length > 0 && !rt.changedFields.length;
  const shopping = !parsed.is_hypothetical_only && !(preserved && parsed.is_synonym_rephrase) &&
    (rt.changedFields.length > 0 || parsed.intents.some(i => ['shopping_requirement', 'modify_requirements', 'answer_clarification'].includes(i)));
  const unchangedShopping = preserved && shopping && !session.pending_confirmations.length;
  if (shopping && !unchangedShopping) return { kind: 'shopping', ids: [], hint: '' };

  if (parsed.intents.includes('compare_current_batch') || parsed.intents.includes('single_sku_followup') ||
      parsed.intents.includes('ask_data_source') || parsed.intents.includes('challenge_result')) {
    const ref = parsed.target_reference;
    if (!parsed.intents.includes('compare_current_batch') && ref.mentioned_model_names.length === 1 && !ref.batch_indices_1based.length) {
      return resolveNamedProduct(session, ref.mentioned_model_names[0]!);
    }
    const target = resolveNaturalLanguageCompare(ref, session.current_batch_sku_ids, productIndex(session));
    if (target.kind === 'no_active_batch' && asksSources(parsed) && !parsed.intents.includes('compare_current_batch')) {
      return { kind: 'qa', ids: [], hint: '仅据已缓存的来源回答；尚未查询的部分应说明没有已核实的记录。' };
    }
    if (target.kind === 'valid_compare') {
      if (parsed.intents.includes('compare_current_batch')) return { kind: 'comparison', ids: target.sku_ids, hint: '' };
      return { kind: 'qa', ids: target.sku_ids, hint: '仅引用当前批的已核实配置及来源。' };
    }
    if (target.kind === 'single_sku_fallback') return { kind: 'qa', ids: [target.sku_id],
      hint: '仅分析所指单款。单品追问直接回答用户所问。用户要求比较时，若当前批次仅有一款，先说明这一点，不补其他机型或生成对比表。'
        + '结合该款实际历史参考价说明与用户预算的差额，并说明已核验的游戏档位和适配结果。根据已知配置分别指出至少一项优点和一项实际限制或取舍，解释对选购的影响，例如重量带来的携带负担或硬盘容量对安装空间的限制。'
        + '只引用已有事实，不推测帧率、续航或散热，不能用通用实测免责声明代替具体限制。' };
    return { kind: 'qa', ids: [], hint: '只能比较当前批次内明确指定的机型，不能替换或补足。' };
  }
  return { kind: 'qa', ids: [], hint: preserved ? '当前选购条件与展示结果保持有效。' : '' };
}

function plan(rt: TurnRuntime, parsed: ParsedTurnOutput, forceEval: boolean) {
  const { session } = rt;
  const intent = classify(rt, parsed);
  const shopping = intent.kind === 'shopping';
  const { games, unsupported_non_gaming_use_raw } = session.requirements;
  const nonGamingOnly = shopping && games.length === 0 && Boolean(unsupported_non_gaming_use_raw);
  const allowNamedCatalog = intent.allowNamedCatalog === true;
  const needs = neededRules(rt, parsed, shopping, intent.ids, allowNamedCatalog);
  let unread = needs.filter(q => !isRead(rt, q));
  if (!shopping) updateAdhoc(rt, intent.ids, needs);
  else if (!nonGamingOnly) refreshQualification(rt, unread, forceEval);
  const stats = ruleStats(session);
  const evaluated = session.catalog_loaded && session.evaluations_revision === session.requirements.requirement_revision &&
    Object.keys(session.evaluations).length === session.products.length;
  if (shopping && evaluated && !stats.hard_pass_count) unread = [];
  const pending = session.pending_confirmations.filter(g => g.blocking_r01);
  const unsupported = nonGamingOnly || (shopping && games.some(g => g.necessity === 'required' && !g.game_id));
  // Confirm an unavailable tier against the read-only source before presenting a fallback.
  const unverifiedTiers = shopping ? unread.filter(q => games.some(g =>
    g.game_id === q.game_id && g.necessity === 'required' && !g.tier_supported)) : [];
  const verifyTier = unverifiedTiers.length > 0;
  if (verifyTier) unread = unverifiedTiers;
  const awaitedGap = pending.find(g => g.type === session.awaiting_clarification);
  const awaitingScope = awaitedGap?.type === 'experience_scope' || awaitedGap?.type === 'unsupported_tier';
  const refusedScope = (awaitingScope || awaitedGap?.type === 'requirement_conflict') &&
    parsed.confirmations.accept_verifiable_experience_scope === false && pending.some(g => g.type === 'experience_scope');
  const refused = !parsed.is_hypothetical_only && !!awaitedGap && (parsed.user_refused_clarification ||
    (awaitedGap.type === 'over_target_budget' && parsed.confirmations.accept_over_target_budget === false) || refusedScope);
  const declinedScope = refused && (awaitingScope || refusedScope);
  const waitingAside = awaitedGap && !rt.changedFields.length &&
    parsed.intents.every(i => i === 'ask_capabilities' || i === 'off_topic');
  const resumeGap = waitingAside && !refused && parsed.intents.length === 1 && parsed.intents[0] === 'ask_capabilities'
    ? awaitedGap : null;
  let expected: ReplyKind = intent.kind === 'comparison' ? 'comparison' : 'qa_answer';
  let reason: Reason | null = null;
  let ids = intent.ids;
  if (resumeGap) {
    expected = 'clarification';
  } else if (shopping || waitingAside || declinedScope) {
    if (unsupported) reason = 'out_of_scope';
    else if (pending.length && (refused || session.clarification_used >= 3)) {
      reason = session.clarification_used >= 3 ? 'clarification_exhausted' : pending.some(g => g.type === 'requirement_conflict') ? 'conflict'
        : pending.some(g => g.type === 'experience_scope' || g.type === 'unsupported_tier') ? 'out_of_scope' : 'insufficient_requirements';
    } else if (verifyTier) expected = 'query';
    else if (pending.length) expected = 'clarification';
    else if (!session.catalog_loaded || unread.length || !evaluated) expected = 'query';
    else if (!session.ranked_qualified_sku_ids.length) reason = stats.unknown_candidate_count > 0 ? 'insufficient_evidence' : 'no_match';
    else expected = 'recommendation';
    if (reason) expected = 'unable_to_recommend';
    ids = declinedScope ? [] : sliceNextBatch(session.ranked_qualified_sku_ids, session.shown_sku_ids).batchSkuIds;
  } else if (unread.length) {
    expected = 'query';
  }
  const knownIds = productIndex(session);
  const missingProducts = intent.ids.filter(id => !knownIds.has(id) && !session.confirmed_missing_keys.includes('sku:' + id));
  if (allowNamedCatalog && !reason) expected = 'query';
  const allowed: ActionName[] = [];
  const needsUserRequirements = pending.some(g =>
    ['missing_game', 'game_necessity_ambiguity', 'requirement_conflict'].includes(g.type));
  const canQuery = !reason && !(shopping && needsUserRequirements);
  if (canQuery && !verifyTier && ((shopping && !session.catalog_loaded) || allowNamedCatalog)) allowed.push('query_products');
  if (!reason && unread.length && (canQuery || verifyTier)) allowed.push('query_game_rules');
  if (expected === 'clarification' && (session.clarification_used < 3 || resumeGap)) allowed.push('ask_clarification');
  allowed.push('submit_reply');
  let hint = intent.hint;
  if (expected === 'unable_to_recommend' && reason === 'no_match' && stats.hard_pass_count === 0) {
    hint = '根据 rule_statistics.hard_fail_reasons，用通俗中文说明用户要求、未满足的款数和目录已知边界。优先解释单项就排除了全部机型的条件，针对该条件给建议。'
      + '例如硬盘容量不足时，写清目录最大硬盘容量，按十进制换算为用户使用的单位（1TB = 1000GB）。'
      + '目录极值只说明该项配置，不代表有机型满足其他条件或已通过游戏核验。给出可由用户确认的调整建议，不擅自放宽条件或编造机型。';
  } else if (expected === 'unable_to_recommend' && reason === 'no_match' && stats.hard_pass_count > 0) {
    hint = '在说明中说清满足预算和其他硬条件的机型有几款，按 rule_statistics.game_fail_reasons.counts 逐项说明必要游戏的具体淘汰原因和款数。'
      + 'overlaps 表示同一批机型同时有多个原因，表述为“其中”，不要重复计数。只使用已核验的结果，不推测超预算机型的游戏表现或差价。'
      + '给出下一步建议：用户可以主动调整预算或其他条件后重新筛选，未经确认不得放宽预算或推荐不达标机型。';
  } else if (nonGamingOnly) {
    hint = '在说明中点明用户提出的具体用途和软件，解释无法据此评估机型。' + capabilities
      + '在下一步建议中列出这四款游戏，引导用户主动选择需要核验的游戏。';
  } else if (declinedScope && reason) {
    hint = '根据待确认项和 expected_reason 说明为什么本次无法推荐。说明所要求的实际体验无法保证，列出已收录的核验范围，并尊重用户的拒绝，不再追问或推荐机型。';
  } else if (resumeGap) {
    const lastQuestion = session.history.findLast(turn => turn.role === 'assistant' && turn.outcome === 'R03')?.text;
    hint = `先在 answer_text 中简答用户问到的内容。问支持范围时列出游戏全名：${capabilities}问判断规则时，说明将电脑配置与游戏收录档位逐项核对，只能判断配置达标，无法验证实际画质和运行表现。`
      + `然后在 question 中只用一个问句接回上次的未决问题：${lastQuestion ?? resumeGap.summary}。本轮不扣额度，不要引入其他条件。`;
  } else if (expected === 'clarification' && pending.some(g => g.type === 'missing_game')) {
    hint = '如果用户同时提到生产力用途和玩游戏，先简要说明只能按游戏配置核验，再问一个问题确认必玩游戏。';
  } else if (expected === 'qa_answer' && asksSources(parsed)) {
    hint += '根据已读来源分三点回答：历史参考价的报价来源及采集日期；项目采用的笔记本 CPU、台式机 CPU 和显卡性能榜单，逐项说明各自的日期。'
      + '按每款电脑实际命中的榜单解释分数，这是配置比较的项目参考口径，并非对这几台电脑的实测跑分。'
      + '说明当前游戏及档位采用的官网和补充页面，并区分页面核验日期与项目配置规则核对日期。'
      + '哪一项未记录日期，就明确说明该项未记录，不借用其他日期。不输出内部文件名、路径或后台映射名。';
  } else if (expected === 'qa_answer' && parsed.intents.length === 1 && parsed.intents[0] === 'off_topic') {
    hint = '用 2–3 句简短作答。第一句直接说明所问事项不在本导购服务范围内；索要外部内容时明确不能联网推荐攻略或文章，'
      + '若承接未支持游戏的选购需求，在同一句点名该游戏并说明无法核验。严禁用通用常识展开分步攻略、参数选购步骤、教程或技术原理科普。'
      + '最后一句用陈述句引导用户说明预算（已知则沿用）并从四款支持游戏中选择，列出游戏全名。' + capabilities
      + '若属售后保修咨询，末句只引导联系品牌官方售后，不编造电话。';
  }
  if (expected === 'clarification') hint += '请调用 ask_clarification，target_gap 指向待确认项，question 只问一个问题。';
  return { expected, reason, ids, missingProducts, hint, shopping, allowNamedCatalog, needs, unread, allowed, stats, resumeGap };
}

type Plan = ReturnType<typeof plan>;

function decisionContext(rt: TurnRuntime, p: Plan, parsed: ParsedTurnOutput, feedback: string | null) {
  const { session } = rt;
  const includeSources = asksSources(parsed);
  const knownIds = p.ids.filter(id => session.products.some(product => product.sku_id === id));
  const availableTiers = availableGameTiers(session.requirements.games, parsed.target_reference.followup_game_id);
  return {
    ...buildWriteContext(session, knownIds, { includeScores: !p.shopping, includeSources }),
    target_sku_ids: p.ids, unread_sku_ids: p.missingProducts,
    message: rt.req.action === 'message' ? rt.req.text : session.history.filter(h => h.role === 'user').at(-1)?.text,
    parsed_turn: parsed, catalog_loaded: session.catalog_loaded, pending_confirmations: session.pending_confirmations,
    ...(availableTiers.length ? {
      available_game_tiers: availableTiers,
      tier_scope_note: '每款游戏未列出的档位均未收录。不要跨游戏借用档位，不建议核验未收录档位或按稳帧目标筛选机型。',
    } : {}),
    clarification_remaining: 3 - session.clarification_used, rule_statistics: p.stats,
    unread_game_rules: p.unread, loaded_game_rule_keys: session.loaded_game_rule_keys,
    confirmed_missing: session.confirmed_missing_keys,
    adhoc_results: p.shopping ? [] : p.ids.flatMap(id => p.needs.flatMap(q => {
      const check = session.adhoc_game_checks[id + ':' + ruleKey(q)];
      return check ? [check.result] : [];
    })),
    ...(includeSources ? {
      price_captured_at: session.price_captured_at,
      benchmark_sources: session.benchmark_sources,
      game_rules_confirmed_at: session.game_rules_confirmed_at,
      game_sources: relevantRules(session, parsed).flatMap(rule =>
        rule.sources.map(({ page_title, url, verified_at }) => ({
          game_name: rule.game_name, tier_name: rule.tier_name, page_title, url, verified_at,
        }))),
    } : {}),
    expected_reply: p.expected, expected_reason: p.reason,
    target_hint: p.hint, allowed_actions: p.allowed, feedback,
  };
}

function submit(rt: TurnRuntime, p: Plan, parsed: ParsedTurnOutput, args: z.infer<typeof SubmitReplyArgsSchema>) {
  const kind = args.reply_kind;
  if (p.expected === 'query') {
    const tools = p.allowed.filter(name => name.startsWith('query_'));
    if (!tools.length) throw new RejectedAction('重复查询已达保护上限，当前仍缺核验依据，不能发布结论。', 'incompatible_reply_kind');
    throw new RejectedAction('当前还有未读取的依据，不能提交回复。请按本轮缺少的数据调用 ' + tools.join(' 或 ') +
      '；游戏和档位取自 unread_game_rules，需求版本取自 requirements.requirement_revision。', 'incompatible_reply_kind');
  }
  if (p.expected === 'clarification' && (kind !== 'recommendation' || !p.shopping || !rt.session.catalog_loaded || p.unread.length)) {
    const gaps = p.resumeGap ? [p.resumeGap.type] : rt.session.pending_confirmations.filter(g => g.blocking_r01).map(g => g.type);
    throw new RejectedAction('当前正在等待用户确认，不能用 submit_reply 提交普通回答或无法推荐。请调用 ask_clarification，' +
      'target_gap 从 ' + [...new Set(gaps)].join('、') + ' 中选一项，question 只问一个确认问题。' +
      (p.resumeGap ? '在 answer_text 中先回答本轮反问。' : ''), 'incompatible_reply_kind');
  }
  // Attempted recommendations with a complete snapshot still go through C1 for unresolved business gaps.
  if (kind !== p.expected && !(kind === 'recommendation' && p.expected === 'clarification')) {
    throw new RejectedAction('请调用 submit_reply，reply_kind 使用 ' + p.expected +
      (p.reason ? '，unable_detail.reason_category 使用 ' + p.reason : '') + '。', 'incompatible_reply_kind');
  }
  const activeField = {
    recommendation: 'card_copies', comparison: 'comparison_copies',
    unable_to_recommend: 'unable_detail', qa_answer: 'answer_text',
  }[kind];
  const fields = ['card_copies', 'comparison_copies', 'unable_detail', 'answer_text'] as const;
  const unused = fields.filter(field => field !== activeField && args[field] !== null);
  if (unused.length) {
    throw new RejectedAction('请将 ' + unused.join('、') + ' 设为 JSON null，仅填写 ' + activeField + '。', 'inactive_reply_fields');
  }
  if (kind === 'recommendation') {
    if (!p.shopping || !args.card_copies || !rt.session.catalog_loaded || p.unread.length) {
      throw new RejectedAction('推荐前须按有效需求查全商品和相关配置档位，并通过资格核验。', 'recommendation_before_validation');
    }
    const draft = batchDraft(rt, p.ids, args.card_copies);
    if (parsed.intents.includes('ask_capabilities') || parsed.secondary_questions.some(q => /支持.{0,8}游戏|哪些游戏/.test(q))) draft.assistant_text = capabilities;
    return publish(rt, draft, p.ids, args.card_copies.map(c => c.sku_id));
  }
  if (kind === 'comparison') {
    if (!args.comparison_copies) throw new RejectedAction('请为每个所选机型提供对比文案。');
    return publish(rt, compareDraft(rt, p.ids, args.comparison_copies), p.ids, args.comparison_copies.map(c => c.sku_id));
  }
  const draft = makeResponse(rt, kind);
  if (kind === 'unable_to_recommend') {
    if (!args.unable_detail || args.unable_detail.reason_category !== p.reason) throw new RejectedAction('请将 unable_detail.reason_category 设为 ' + p.reason + '。', 'wrong_reason_category');
    draft.unable_to_recommend = args.unable_detail;
  } else {
    if (!args.answer_text?.trim()) throw new RejectedAction('请提供针对本轮问题的简短回答。');
    draft.assistant_text = args.answer_text;
  }
  const allowedUrls = asksSources(parsed) ? sourceUrls(rt.session.products, relevantRules(rt.session, parsed), p.ids) : undefined;
  return publish(rt, draft, p.ids, undefined, allowedUrls);
}

const callsSchema = z.array(z.object({ name: z.string(), arguments: z.unknown() }).strict()).nonempty();
const known = (name: string): name is ActionName => Object.hasOwn(ActionSchemas, name);

export async function runMode2ActionLoop(rt: TurnRuntime, parsed: ParsedTurnOutput) {
  let feedback: string | null = null;
  let refresh = false;
  let duplicateCount = 0;
  for (let step = 1; step <= rt.config.MAX_ACTION_STEPS; step++) {
    rt.assertActive();
    const p = plan(rt, parsed, refresh);
    refresh = false;
    if (duplicateCount > rt.config.MAX_DUPLICATE_QUERY_INTERCEPTS) p.allowed = p.allowed.filter(name => !name.startsWith('query_'));
    const raw = await rt.call('decide', decisionContext(rt, p, parsed, feedback), p.allowed, Boolean(p.resumeGap));
    rt.assertActive();
    const result = callsSchema.safeParse(raw);
    const names = result.success ? result.data.map(c => known(c.name) ? c.name : 'unknown_action') : [];
    rt.event('mode2_step', { step, actions: names });
    let action = 'model_output';
    try {
      if (!result.success) throw new RejectedAction('请仅通过提供的工具选择行动。', 'invalid_action_format');
      const calls = result.data;
      const terminal = calls.find(c => c.name === 'ask_clarification' || c.name === 'submit_reply');
      if (terminal && calls.length !== 1) {
        action = terminal.name;
        throw new RejectedAction('禁止同轮查询并提交，且每轮只能有一个终结动作。', 'mixed_actions');
      }
      const prepared = [];
      const seen = new Set<string>();
      for (const call of calls) {
        action = known(call.name) ? call.name : 'unknown_action';
        if (!known(call.name) || !p.allowed.includes(call.name)) {
          const cached = action === 'query_products' && rt.session.catalog_loaded ||
            action === 'query_game_rules' && p.needs.length > 0 && p.needs.every(q => isRead(rt, q));
          if (cached) {
            duplicateCount++;
            rt.event('tool_call', { tool: action, status: 'cached' });
          }
          throw new RejectedAction('该动作不可用。请使用当前 allowed_actions 并复用已有结果。',
            cached ? 'query_cached' : action === 'ask_clarification' ? 'clarification_unavailable' : 'unavailable_action');
        }
        switch (call.name) {
          case 'submit_reply':
            return submit(rt, p, parsed, SubmitReplyArgsSchema.parse(call.arguments));
          case 'ask_clarification': {
            const args = (p.resumeGap ? CapabilityClarificationArgsSchema : AskClarificationArgsSchema).parse(call.arguments);
            if (p.expected !== 'clarification' || !rt.session.pending_confirmations.some(g => g.blocking_r01 && g.type === args.target_gap) ||
                (p.resumeGap && p.resumeGap.type !== args.target_gap)) {
              throw new RejectedAction('请仅对尚未确认的关键缺口提问。');
            }
            const draft = makeResponse(rt, 'clarification');
            draft.assistant_text = 'answer_text' in args && typeof args.answer_text === 'string'
              ? args.answer_text.trim() + '\n' + args.question.trim() : args.question;
            const response = publish(rt, draft, [], undefined, undefined, { consumeClarification: !p.resumeGap });
            rt.session.awaiting_clarification = args.target_gap;
            return response;
          }
          case 'query_products':
            prepared.push(prepareQuery(rt, { name: call.name, args: QueryProductsArgsSchema.parse(call.arguments) }, p.unread, seen, p.ids, p.shopping, p.allowNamedCatalog));
            break;
          case 'query_game_rules':
            prepared.push(prepareQuery(rt, { name: call.name, args: QueryGameRulesArgsSchema.parse(call.arguments) }, p.unread, seen, p.ids, p.shopping));
            break;
        }
      }
      await runQueries(rt, prepared);
      refresh = true;
      feedback = null;
    } catch (error) {
      if (!(error instanceof RejectedAction || error instanceof z.ZodError)) throw error;
      feedback = error instanceof z.ZodError ? '所选动作参数结构不符，需求已锁定，请按该工具 Schema 提交。' : error.message;
      rt.event('action_intercept', { step, action, reason: error instanceof z.ZodError ? 'invalid_arguments' : error.code });
      rt.correct(feedback);
    }
  }
  throw new Error('GATE_EXHAUSTED');
}
