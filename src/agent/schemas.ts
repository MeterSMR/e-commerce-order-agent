import 'server-only';
import { z } from 'zod';

const gameId = z.enum(['GAME-01', 'GAME-02', 'GAME-03', 'GAME-04'])
  .describe('依次对应英雄联盟、无畏契约、原神、黑神话：悟空。范围外游戏用 null。');
const tierId = z.enum(['min', 'support', 'rec', 'high']);
const numeric = z.number().positive().nullable();

export const GapSchema = z.enum([
  'missing_game', 'over_target_budget', 'experience_scope', 'unsupported_tier',
  'requirement_conflict', 'game_necessity_ambiguity',
]);

export const ParsedTurnSchema = z.object({
  intents: z.array(z.enum([
    'shopping_requirement', 'modify_requirements', 'answer_clarification',
    'load_more', 'compare_current_batch', 'single_sku_followup', 'ask_data_source',
    'challenge_result', 'hypothetical_question', 'cancel_comparison', 'end_task',
    'reset_task', 'ask_capabilities', 'off_topic',
  ])).min(1).describe(
    '按用户本轮请求的实际任务识别意图。ask_capabilities 仅用于询问本导购本身的支持游戏、配置核验方式、价格或数据口径、服务边界。'
    + '用户正在回答上一轮的澄清时，即使语气带质疑，同意或拒绝已提议的核验范围都属于 answer_clarification；仅询问为什么、没有表态时才按实际问题归类。'
    + '基于本地 28 款商品目录或 4 款游戏依据的具体选购、比较、追问和来源查询沿用各自的意图。'
    + '其余需要通用常识或联网信息的泛咨询一律归入 off_topic，包括索要外部攻略或推荐文章、硬件架构与技术原理科普、泛选机教程、实时比价下单、售后保修及旅游闲聊。'
    + '例如“你能联网吗”是询问服务边界，“有没有攻略推荐来看看”是索要外部内容，仅填 off_topic。混有实质选购需求时同时保留对应选购意图。',
  ),
  secondary_questions: z.array(z.string()),
  is_synonym_rephrase: z.boolean(),
  is_hypothetical_only: z.boolean(),
  user_refused_clarification: z.boolean().describe('仅当导购已就仍待确认的事项提问，且用户明确拒答、拒绝所提方案或坚持原要求时填 true。首次陈述硬性要求、只问原因或含糊回答均填 false。'),
  confirmations: z.object({
    accept_over_target_budget: z.boolean().nullable().describe('明确同意超目标预算填 true；仅当用户明确拒绝导购已提出的超目标预算方案时填 false。首次陈述预算或未表态填 null。'),
    accept_verifiable_experience_scope: z.boolean().nullable().describe('明确同意只按已收录配置核验填 true；仅当用户拒绝导购已提出的这一方案、仍坚持原体验目标时填 false。首次陈述画质帧率要求或未表态填 null。'),
    accept_fallback_tier_game_ids: z.array(gameId),
  }).strict(),
  requirement_patch: z.object({
    budget_action: z.enum(['keep', 'set', 'clear']),
    budget_kind: z.enum(['hard_max', 'hard_min', 'target', 'preferred_range', 'target_with_hard_max']).nullable()
      .describe('首次给出单一预算且不带模糊词，如“预算 12000”，填 hard_max；带“左右/大概/上下/差不多”等模糊词，如“9000 左右”，填 target。已有预算仅改金额时 budget_preserves_existing_nature 填 true，沿用原性质。明确要求硬下限填 hard_min，期望区间填 preferred_range，目标加硬上限填 target_with_hard_max。保留未撤销的旧边界。'),
    budget_value_1: numeric.describe('以元填写硬上限、明确要求的硬下限、目标金额或期望区间低端。首次设定的无模糊词单一预算填作上限。'),
    budget_value_2: numeric.describe('期望区间高端或目标加硬上限中的上限。双硬边界时 budget_kind=hard_max，值1为上限，值2为明确下限。'),
    budget_preserves_existing_nature: z.boolean().describe('已有预算，本轮只替换金额（如“预算改12000”）时填 true，沿用原预算性质。首次设定或明确改性质（如“改为最高12000”）填 false。'),
    games_action: z.enum(['keep', 'merge', 'replace', 'clear']).describe('从纯非游戏用途明确改按游戏选购但未点名游戏时，填 replace 并传空 games；仅修改预算等其他条件时沿用原游戏。'),
    games: z.array(z.object({
      raw_game_name: z.string().min(1).describe('摘录用户原话中的具体游戏名，保留简称、错字及手游/手机版限定。只说“玩游戏”不创建游戏条目。'),
      mapped_game_id: gameId.nullable().describe('根据上下文把常见口语简称、缩写及明显错别字映射到对应的 PC 游戏。英雄联盟（如 lol）填 GAME-01，无畏契约（如瓦）填 GAME-02，原神（如元神）填 GAME-03，黑神话：悟空（如黑猴、黑悟空）填 GAME-04。无法确认、明确范围外的游戏（如赛博朋克 2077、永劫无间、CSGO）及手游/手机版（如英雄联盟手游）一律填 null。'),
      necessity: z.enum(['required', 'optional', 'ambiguous']).describe('仅说偶尔玩、未说明能否放弃时填 ambiguous。明确表示可以放弃或能兼顾更好时填 optional。'),
      requested_tier_raw: z.string().nullable().describe('用户明确指定档位才填原话，没指定时为 null。'),
      mapped_tier_id: tierId.nullable().describe('仅对应本人要求的档位，不替换为较低档位。原神最低档映射为 support。'),
    }).strict()),
    hardware_patch: z.object({
      min_ram_gb: numeric, clear_ram: z.boolean(),
      min_storage_gb: numeric.describe('用户要求的最低标称硬盘容量，按十进制 GB 填写。1TB 填 1000，2TB 填 2000，512GB 填 512。TB 不按 1024 换算。未提及填 null。'),
      clear_storage: z.boolean(),
      max_weight_kg: numeric, clear_weight: z.boolean(),
      min_refresh_hz: numeric, clear_refresh_hz: z.boolean(),
      screen_size_min_in: numeric, screen_size_max_in: numeric, clear_screen_size: z.boolean(),
      os_family: z.enum(['windows_11', 'windows_10', 'macos', 'harmonyos']).nullable(), clear_os: z.boolean(),
    }).strict(),
    soft_preferences_action: z.enum(['keep', 'merge', 'replace', 'clear']),
    soft_preferences: z.array(z.object({
      key: z.enum(['lighter_weight', 'lower_price', 'higher_refresh', 'higher_performance', 'larger_screen', 'smaller_screen', 'brand_preference']),
      raw_text: z.string(),
      brand_values: z.array(z.string()).nullable(),
    }).strict()),
    mentioned_weight: z.boolean(),
    mentioned_screen: z.boolean(),
    unsupported_non_gaming_use_raw: z.string().min(1).nullable().describe('明确按纯非游戏用途（剪辑、建模、设计、办公、编程等）选购时摘录用途原话，如“4K 视频剪辑、PR、Blender 建模”，意图为选购或改条件。只说预算或便携、只作咨询或假设均填 null。提到玩游戏或任何具体游戏名均填 null，包括“编程也玩游戏”和未支持的 CSGO。已有游戏需求时，只有明确改为纯非游戏用途才填写。'),
    experience_target_raw: z.string().nullable().describe('仅硬性体验要求；追问是否能达到时为 null。'),
    detected_conflict_detail: z.string().nullable().describe('本轮仍存在且需要用户确认的矛盾；明确改条件覆盖旧值不用确认。'),
  }).strict(),
  target_reference: z.object({
    scope: z.enum(['none', 'all_current_batch', 'batch_indices', 'model_names', 'suspected_out_of_batch']),
    batch_indices_1based: z.array(z.number().int().min(1).max(3)),
    mentioned_model_names: z.array(z.string()),
    followup_game_name: z.string().nullable(),
    followup_game_id: gameId.nullable(),
    followup_tier_id: tierId.nullable(),
  }).strict().describe('即使尚无推荐批次，点名问一款电脑的配置、性能分或能否玩某游戏也是 single_sku_followup。提取用户点名的机型原称和追问的游戏至此；只有用户明确改选购条件时才同时更新需求。'),
}).strict();

export type ParsedTurnOutput = z.infer<typeof ParsedTurnSchema>;

const cardCopy = z.object({
  sku_id: z.string(), highlights: z.array(z.string().min(1)).min(1).max(2),
  limitations: z.array(z.string().min(1)).max(2),
}).strict();
const comparisonCopy = z.object({
  sku_id: z.string(), drawbacks: z.string().min(1), selection_advice: z.string().min(1),
}).strict();

export const BatchCopySchema = z.object({cards: z.array(cardCopy).min(1).max(3)}).strict();
export const ComparisonCopySchema = z.object({items: z.array(comparisonCopy).min(2).max(3)}).strict();

export const SubmitReplyArgsSchema = z.object({
  reply_kind: z.enum(['recommendation', 'comparison', 'qa_answer', 'unable_to_recommend']),
  card_copies: z.array(cardCopy).nullable().describe('仅 recommendation 填每个目标 SKU 的卡片文案，其他类型填 JSON null。'),
  comparison_copies: z.array(comparisonCopy).nullable().describe('仅 comparison 填每个目标 SKU 的对比文案，其他类型填 JSON null。'),
  unable_detail: z.object({
    reason_category: z.enum(['no_match', 'insufficient_requirements', 'conflict', 'insufficient_evidence', 'out_of_scope', 'clarification_exhausted']),
    title: z.string().min(1), explanation: z.string().min(1),
    next_steps: z.array(z.string().min(1)).min(1).max(4),
  }).strict().nullable().describe('仅 unable_to_recommend 填无法推荐的原因与建议，其他类型填 JSON null。'),
  answer_text: z.string().nullable().describe('仅 qa_answer 填简短回答；推荐、对比和无法推荐均填 JSON null，不附加引导或重复摘要。'),
}).strict();

export const QueryProductsArgsSchema = z.object({
  requirement_revision: z.number().int().nonnegative(),
  mode: z.enum(['catalog_all', 'by_sku_ids']),
  sku_ids: z.array(z.string()).nullable(),
  include_sources: z.boolean(),
}).strict();
export const QueryGameRulesArgsSchema = z.object({
  requirement_revision: z.number().int().nonnegative(),
  queries: z.array(z.object({game_id: z.string(), tier_id: z.string().nullable()}).strict()).min(1),
}).strict();
export const AskClarificationArgsSchema = z.object({
  question: z.string().min(1), target_gap: GapSchema,
}).strict();
export const CapabilityClarificationArgsSchema = AskClarificationArgsSchema.extend({
  question: z.string().min(1).regex(/\S/).describe('衔接当前未决缺口的一个问句。'),
  answer_text: z.string().min(1).regex(/\S/).describe(
    '先用简短陈述直接回答用户的反问。问支持哪些游戏时列出支持的游戏；问核验规则时解释所问规则及其边界。配置核验不保证实际画质或帧率。衔接原缺口的问句只写在 question。',
  ),
});
export const ActionSchemas = {
  query_products: QueryProductsArgsSchema,
  query_game_rules: QueryGameRulesArgsSchema,
  ask_clarification: AskClarificationArgsSchema,
  submit_reply: SubmitReplyArgsSchema,
};
export type ActionName = keyof typeof ActionSchemas;
export type SubmitReplyArgs = z.infer<typeof SubmitReplyArgsSchema>;
