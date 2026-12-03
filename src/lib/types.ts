import type { ParsedTurnOutput } from '@/agent/schemas';
export type { ParsedTurnOutput };

// === 1. data/runtime/products.json ===
export type OsFamily = 'windows_11' | 'windows_10' | 'macos' | 'harmonyos' | 'other';
export type CpuMatchStatus = 'matched' | 'unmatched' | 'ambiguous';
export type GpuMatchStatus = 'matched' | 'integrated_only' | 'unmatched' | 'ambiguous';
export type GpuReferenceType = 'laptop_dgpu' | 'desktop_or_mobile_dgpu' | 'desktop_dgpu' | 'igpu';

export interface ProductSource {
  source_id: string;
  source_type: string;
  publisher: string;
  source_url: string;
  captured_at: string; // YYYY-MM-DD
}

export interface ProductPrice {
  offer_id: string;
  price_min_cny: number | null;
  price_max_cny: number | null;
  price_type: string;
  captured_at: string; // "2026-11-05"
  price_conditions: string | null; // 如 ZOL-2121879 的颜色/地区条件价备注
}

export interface ProductSpecs {
  os_raw: string | null;
  os_family: OsFamily;
  os_64bit: boolean | null; // Win11 -> true; Win10含"64" -> true 否则 null; 非Windows -> false
  cpu_model: string;
  gpu_model: string;
  gpu_type_raw: string;
  is_dgpu: boolean;
  vram_gb: number | null;
  vram_raw: string | null;
  ram_gb: number | null;
  storage_gb: number | null; // 1TB 按 1000GB 存
  screen_size_in: number | null;
  screen_resolution: string | null;
  refresh_hz: number | null;
  weight_kg: number | null;
  battery_wh: number | null;
}

export interface ProductBenchmarks {
  cpu_mark: number | null;
  cpu_match_status: CpuMatchStatus;
  cpu_benchmark_source: string | null; // 源快照标识，展示前与本期榜单核对
  /** 仅后台溯源与 Trace 使用，严禁透出前端 */
  cpu_matched_name: string | null;
  g3d_mark: number | null;
  gpu_match_status: GpuMatchStatus;
  gpu_reference_type: GpuReferenceType | null;
  /** 仅后台溯源与 Trace 使用，严禁透出前端 */
  gpu_matched_name: string | null;
}

export interface ProductItem {
  sku_id: string;
  catalog_order: number; // 1..28，同分同价兜底排序用
  brand: string;
  model_name: string;
  catalog_type: '游戏本' | '办公/轻薄本';
  price: ProductPrice;
  specs: ProductSpecs;
  benchmarks: ProductBenchmarks;
  sources: ProductSource[];
}

export interface ProductCatalogFile {
  meta: {
    schema_version: '1.0';
    catalog_version: 'V1.0';
    price_captured_at: string; // "2026-11-05"
    generated_at: string;
    source_snapshots: {
      catalog_xlsx: string;
      laptop_cpu_csv: string;
      desktop_cpu_xlsx: string;
      gpu_csv: string;
    };
    total_skus: number;
  };
  items: ProductItem[];
}

// === 2. data/runtime/game-rules.json ===
export type SupportedGameId = 'GAME-01' | 'GAME-02' | 'GAME-03' | 'GAME-04';
export type GameTierId = 'min' | 'support' | 'rec' | 'high';

export interface GameRuleTier {
  game_id: SupportedGameId;
  game_name: string;
  tier_id: GameTierId;
  tier_name: string;
  requirements: {
    os_min: 'win10_64';
    cpu_mark_min: number | null;
    cpu_branches: Array<{
      raw_model: string;
      cpu_mark: number | null;
      source: string | null;
      is_project_proxy: boolean;
    }>;
    require_dgpu: true;
    g3d_mark_min: number | null;
    gpu_branches: Array<{
      raw_model: string;
      g3d_mark: number | null;
      reference_type: GpuReferenceType | null;
      selected: boolean;
    }>;
    vram_gb_min: number | null; // null 表示官方未单列，直接 PASS
    ram_gb_min: number;
    storage_gb_min: number;
  };
  project_adopted_notes: string[];
  advisory_notes: string[]; // SSE/DX11/SSD 与非帧率提示，不阻断资格
  sources: Array<{
    source_id: string;
    page_title: string;
    url: string;
    verified_at: string;
  }>;
}

export interface GameRule {
  game_id: SupportedGameId;
  game_name: string;
  aliases: string[];
  platform: string;
  default_tier_id: GameTierId;
  default_tier_note: string;
  tiers: Omit<GameRuleTier, 'game_id' | 'game_name'>[];
}

export interface GameRulesFile {
  meta: {
    schema_version: '1.0';
    rules_version: 'V1.0';
    confirmed_at: string; // "2026-11-09"
    generated_at: string;
    supported_game_count: number;
    supported_tier_count: number;
  };
  games: GameRule[];
}

// === 3. 工具统一返回包 ===
export type ToolErrorType = 'INVALID_PARAMS' | 'DATA_READ_FAILED' | 'TIMEOUT';

export interface ToolEnvelope<T> {
  status: 'ok' | 'error';
  data: T | null;
  error: {
    error_type: ToolErrorType;
    message: string;
    retryable: boolean;
  } | null;
  meta: {
    requirement_revision: number;
    data_version: string;
    read_at: string;
  };
}

export interface QueryProductsInput {
  requirement_revision: number;
  mode: 'catalog_all' | 'by_sku_ids';
  sku_ids?: string[];
  include_sources?: boolean; // 默认 true
}

export interface BenchmarkSource {
  name: string | null;
  snapshot_date: string | null;
}

export type BenchmarkSources = Record<'laptop_cpu' | 'desktop_cpu' | 'gpu', BenchmarkSource>;

export interface QueryProductsData {
  items: ProductItem[];
  not_found_sku_ids: string[];
  total_catalog_count: number; // 28
  price_captured_at: string | null;
  benchmark_sources: BenchmarkSources | null;
}

export interface QueryGameRulesInput {
  requirement_revision: number;
  queries: Array<{ game_id: string; tier_id?: string }>;
}

export interface QueryGameRulesData {
  game_rules_confirmed_at: string | null; // 项目确认规则口径的日期，逐页核验日期见 matched[].sources
  matched: GameRuleTier[];
  unsupported_games: string[]; // 附带 4 款支持游戏清单供说明
  supported_game_names: ['英雄联盟', '无畏契约', '原神', '黑神话：悟空'];
  unsupported_tiers: Array<{
    game_id: SupportedGameId;
    requested_tier: string;
    available_tiers: Array<{ tier_id: GameTierId; tier_name: string }>;
  }>;
}

export type TriState = 'PASS' | 'FAIL' | 'UNKNOWN';
export type TurnOutcomeCode = 'R01' | 'R02' | 'R03' | 'R04';

export type BudgetConstraint =
  | { kind: 'none' }
  | { kind: 'hard_max'; max_cny: number; hard_min_cny: number | null }
  | { kind: 'hard_min'; min_cny: number }
  | { kind: 'target'; target_cny: number; accepted_over_target: boolean }
  | { kind: 'preferred_range'; low_cny: number; high_cny: number; hard_min_cny: number | null; accepted_over_target: boolean }
  | { kind: 'target_with_hard_max'; target_cny: number; hard_max_cny: number; hard_min_cny: number | null };

export interface GameRequirement {
  game_id: SupportedGameId | null;       // null 表示范围外游戏
  raw_game_name: string;                 // 用户原话游戏名
  necessity: 'required' | 'optional' | 'ambiguous';
  requested_tier_raw: string | null;     // 用户原话档位（如“推荐配置”“最高画质”）
  resolved_tier_id: GameTierId | null;   // 映射到已收录档位；未收录为 null
  used_default_tier: boolean;            // true 时须在结果中注明采用最低/支持档
  default_tier_explanation: string | null;
  tier_supported: boolean;               // false 表示指定档位本地未收录
}

export interface HardwareConstraints {
  min_ram_gb: number | null;
  min_storage_gb: number | null;         // 1TB 按 1000GB 归一化
  max_weight_kg: number | null;
  min_refresh_hz: number | null;
  screen_size_min_in: number | null;
  screen_size_max_in: number | null;
  os_family: OsFamily | null;
}

export type SoftPreferenceKey =
  | 'lighter_weight'
  | 'lower_price'
  | 'higher_refresh'
  | 'higher_performance'
  | 'larger_screen'
  | 'smaller_screen'
  | 'brand_preference';

export interface SoftPreference {
  key: SoftPreferenceKey;
  raw_text: string;
  brand_values?: string[]; // 仅 brand_preference 时有值
  priority: number;        // 1 为最高优先级，按用户表达顺序排列
}

export interface EffectiveRequirements {
  requirement_revision: number;
  budget: BudgetConstraint;
  games: GameRequirement[];
  /** 明确按纯非游戏用途选购时，记录用户对用途的表述。 */
  unsupported_non_gaming_use_raw: string | null;
  hardware: HardwareConstraints;
  soft_preferences: SoftPreference[];
  /** 用户是否明确提出关心屏幕或重量（决定单卡与对比表是否额外展示对应行） */
  mentioned_attributes: {
    weight: boolean;
    screen: boolean;
  };
  /** 用户提出的体验类诉求原话（如“高画质稳 60 帧”），等待确认口径用 */
  experience_target: {
    raw_text: string;
    accepted_verifiable_scope: boolean;
  } | null;
  /** 仅用于重评说明“相对上次条件的主要变化” */
  last_change_summary: string | null;
}

export type PendingConfirmationType =
  | 'missing_game'
  | 'over_target_budget'
  | 'experience_scope'
  | 'unsupported_tier'
  | 'requirement_conflict'
  | 'game_necessity_ambiguity';

export interface PendingConfirmation {
  id: string;
  type: PendingConfirmationType;
  blocking_r01: boolean; // true 时发布检查 C1 强制阻止 R01
  summary: string;       // 给模型参考的结构化缺口摘要
  metadata?: {
    min_qualified_price_cny?: number;
    target_budget_cny?: number;
    game_name?: string;
    requested_tier?: string;
    available_tiers?: string[];
    conflict_detail?: string;
  };
}

export interface DimensionCheckResult {
  status: TriState;
  reason: string;
}

export interface HardConstraintEval {
  overall: TriState;
  budget_status: TriState;
  budget_band: 'within_target' | 'crossing_target' | 'over_target_within_hard_max' | 'over_target_unbounded' | 'none';
  price_note: string | null;
  dimensions: Partial<Record<'budget' | 'ram' | 'storage' | 'weight' | 'refresh_hz' | 'screen_size' | 'os', DimensionCheckResult>>;
  fail_reasons: string[];
  unknown_reasons: string[];
}

export interface SingleGameSuitabilityEval {
  game_id: SupportedGameId;
  tier_id: GameTierId;
  tier_name: string;
  overall: TriState;
  dimensions: {
    os: DimensionCheckResult;
    cpu: DimensionCheckResult;
    gpu: DimensionCheckResult;
    vram: DimensionCheckResult;
    ram: DimensionCheckResult;
    storage: DimensionCheckResult;
  };
  fail_dimensions: Array<keyof SingleGameSuitabilityEval['dimensions']>;
  unknown_dimensions: Array<keyof SingleGameSuitabilityEval['dimensions']>;
  project_adopted_notes: string[];
  advisory_notes: string[];
}

export interface CandidateEvaluation {
  sku_id: string;
  evaluated_at_revision: number;
  hard_eval: HardConstraintEval;
  /** 仅当 hard_eval.overall === 'PASS' 时计算；否则为 null（遵循 FR-03/04 固定顺序） */
  required_game_evals: Record<string, SingleGameSuitabilityEval> | null; // key: `${game_id}:${tier_id}`
  optional_game_evals: Record<string, SingleGameSuitabilityEval> | null;
  /** 额外探测该款是否满足同一必玩游戏的更高已收录档位（用于卡片“更高档位余量”及对比表差异） */
  higher_tier_headroom: Array<{ game_id: SupportedGameId; tier_id: GameTierId; tier_name: string }>;
  overall_status: TriState; // PASS = hard PASS && 全部必要游戏 PASS
}

export interface AdhocGameCheck {
  sku_id: string;
  game_id: SupportedGameId;
  tier_id: GameTierId;
  result: SingleGameSuitabilityEval;
  checked_at: string;
}

export interface ConversationTurnRecord {
  role: 'user' | 'assistant';
  text: string;
  request_id: string;
  requirement_revision: number;
  outcome?: TurnOutcomeCode;
  created_at: string;
}

export interface RetryContext {
  failed_request_id: string;
  requirement_revision: number;
  entry_mode: 'action_loop' | 'direct_write';
  retry_used: 0 | 1; // 达到 1 后不可再手动重试
  /** 条件是否在该失败请求中已发生实质变更（决定失败时是否保留旧批次） */
  condition_changed_in_failed_turn: boolean;
  /** entry_mode === 'action_loop' 时保存的模式 1 冻结解析结果 */
  frozen_parsed_turn?: ParsedTurnOutput;
  awaiting_clarification_before_failure?: PendingConfirmationType | null;
  /** Parse itself failed, so no semantic snapshot exists yet. Memory only. */
  unparsed_text?: string;
  changed_fields?: string[];
  /** entry_mode === 'direct_write' 时保存的目标操作与 SKU */
  direct_write_payload?: {
    kind: 'load_more' | 'compare';
    target_sku_ids: string[];
  };
}

export interface SessionState {
  session_id: string;
  session_epoch: number; // 每次点击“重新开始”递增，用于精准丢弃旧 epoch 的迟到响应
  task_ended: boolean;   // 用户明确说“不买了先结束”后置 true；再发选购按新任务清状态
  created_at: number;
  last_active_at: number;

  // --- 1. 当前有效需求 ---
  requirements: EffectiveRequirements;

  // --- 2. 已缓存事实与依据（同会话只读复用） ---
  products: ProductItem[];
  rule_cache: Record<string, GameRuleTier>;
  price_captured_at: string | null;
  benchmark_sources: BenchmarkSources | null;
  game_rules_confirmed_at: string | null;
  catalog_loaded: boolean;
  loaded_game_rule_keys: string[]; // 如 "GAME-01:min"、"GAME-03:support"
  confirmed_missing_keys: string[]; // 本地已确认缺项（禁止重复查）

  // --- 3. 校验与排序结论（绑定 requirement_revision） ---
  evaluations_revision: number;
  evaluations: Record<string, CandidateEvaluation>; // key = sku_id
  ranked_qualified_sku_ids: string[];               // 按 FR-05 排好序的全量合格 SKU
  adhoc_game_checks: Record<string, AdhocGameCheck>; // 单款追问只读校验，key = `${sku_id}:${game_id}:${tier_id}`

  // --- 4. 信息缺口与待确认事项 ---
  pending_confirmations: PendingConfirmation[];
  awaiting_clarification: PendingConfirmationType | null; // 已发布且仍在等待回答的缺口

  // --- 5. 任务进度与并发控制 ---
  clarification_used: number;         // 0..3，改条件不重置，仅“重新开始”或新任务清零
  shown_sku_ids: string[];            // 仅发布检查通过且成功返回后追加
  current_batch_sku_ids: string[];    // 当前展示批次（0..3）
  current_batch_cards: ProductCardVM[] | null;
  last_comparison_table: ComparisonTableVM | null;
  retry_context: RetryContext | null;
  history: ConversationTurnRecord[];  // 仅保留最近 12 条用于模式 1 上下文指代消解

  // --- 运行时并发锁（不序列化） ---
  in_flight: {
    request_id: string;
    abort_controller: AbortController;
    started_at: number;
  } | null;
}

/** 前端顶部状态标枚举（严格映射 02 PRD 第 5 章，不透出 R01–R04 编码） */
export type UiTaskBadge =
  | 'idle'                 // 首页空态或 R01 正常完成：顶部不显示状态标
  | 'processing'           // 请求处理中（仅前端本地置位）
  | 'waiting_user'         // R03：等待补充/确认
  | 'unable_to_recommend'  // R02：无法推荐（无重试按钮）
  | 'execution_error';     // R04：执行异常（异常卡片内最多 1 次重试按钮）

export interface ConditionSummaryVM {
  visible: boolean; // 默认首页（空态）为 false
  budget_label: string | null;        // 例：“最高 10,000 元” / “9,000 元左右”
  required_games: string[];           // 例：[“英雄联盟（最低配置）”]
  optional_games: string[];           // 例：[“原神（附加，支持配置）”]
  hardware_constraints: string[];     // 例：[“内存 ≥ 16GB”]
  soft_preferences: string[];         // 例：[“更看重轻薄”]
}

export interface ProductCardVM {
  sku_id: string;
  /** 字段 1：品牌+完整型号（自动去重品牌前缀；数据层留全称供唯一标识与悬浮 title，UI 限 2 行折断末尾后缀加省略号展示） */
  display_name: string;
  /** 字段 2：参考价文本（如“¥7,299（参考价）”或“¥11,899–12,499（参考价）”） */
  price_label: string;
  price_condition_note: string | null; // 有条件价备注时由程序直填
  /** 字段 3：核心配置（程序直填，单卡绝不放“性能分 X”） */
  specs: {
    cpu: string;
    gpu_with_vram: string;            // 例：“RTX 5060 Laptop GPU（8GB 显存）”
    ram: string;                      // 例：“16GB”
    storage: string;                  // 例：“1TB” 或 “512GB”（1000GB 展示为 1TB）
    screen?: string;                  // 仅用户明确关心屏幕时程序补充
    weight?: string;                  // 仅用户明确关心重量时程序补充（null 填“未知”）
  };
  /** 字段 4：仅在存在附加游戏或更高档位余量时非空；否则为 null，由批次标题统一展示 */
  game_suitability_note: string | null;
  /** 字段 5：模型撰写，1–2 条短句 */
  highlights: string[];
  /** 字段 6：模型撰写，无须补充时为 []（UI 省略该行） */
  limitations: string[];
}

export interface RecommendationBatchVM {
  batch_index: number;                // 1-based（第 1 批、第 2 批...）
  total_qualified_count: number;
  has_more: boolean;
  /** 批次上方标题提示：本批数量 + 必玩游戏档位 + 项目口径与非帧率保证提示 */
  batch_header_summary: string;
  /** 若刚发生条件变更，简述相对上次条件的主要变化 */
  change_notice: string | null;
  cards: ProductCardVM[];             // 1..3 张
}

export interface ComparisonTableRowVM {
  key: 'price' | 'cpu' | 'gpu' | 'ram' | 'storage' | 'weight' | 'screen' | 'game_suitability' | 'drawbacks' | 'selection_advice';
  label: string;
  /** 与 columns 顺序一一对应 */
  values: string[];
}

export interface ComparisonTableVM {
  sku_ids: string[];                  // 2..3 款
  columns: Array<{ sku_id: string; display_name: string }>;
  rows: ComparisonTableRowVM[];       // 除 drawbacks / selection_advice 外全由程序直填
  /** 固定表底说明（程序直填） */
  footer_note: '性能分越高综合性能越强，仅供参考；配置达标不代表实际画质与帧率表现。';
}

export interface UnableToRecommendVM {
  reason_category: 'no_match' | 'insufficient_requirements' | 'conflict' | 'insufficient_evidence' | 'out_of_scope' | 'clarification_exhausted';
  title: string;
  explanation: string;
  next_steps: string[];               // 可选后续操作建议（纯文本提示，不含自动放宽）
}

export interface ExecutionErrorVM {
  error_code: 'MODEL_ERROR' | 'DATA_ERROR' | 'TIMEOUT' | 'GATE_EXHAUSTED';
  message: string;
  can_retry: boolean;                 // retry_used < 1 时为 true，用尽后为 false
  failed_request_id: string;
}

export type TurnResponseKind =
  | 'recommendation'      // R01：展示商品卡片批次
  | 'comparison'          // 批内对比：展示单张对比表
  | 'qa_answer'           // 事实追问 / 单款跨游戏追问 / 仅1款对比分析 / 范围外说明
  | 'clarification'       // R03：等待用户补充或确认（1 个问题）
  | 'unable_to_recommend' // R02：业务无法推荐（无重试按钮）
  | 'execution_error'     // R04：执行异常或超时（最多 1 次重试按钮）
  | 'exhausted_batch'     // 查看更多已全部展示完，保留当前批
  | 'task_ended'          // 用户说“不买了先结束”
  | 'reset_done';         // 重开完成，恢复空白首页

export interface ChatTurnResponse {
  request_id: string;
  session_id: string;
  session_epoch: number;
  requirement_revision: number;
  ui_badge: UiTaskBadge;
  response_kind: TurnResponseKind;
  /** 是否保留页面现有推荐批次与对比选择（如单款追问、换批失败、已全部展示） */
  preserve_current_batch: boolean;
  clear_comparison?: boolean;
  /** 仅在 R01 之外或需要简短引导时展示气泡文本；R01 正常出卡时为 null（不另附重复长文） */
  assistant_text: string | null;
  condition_summary: ConditionSummaryVM;
  recommendation_batch: RecommendationBatchVM | null;
  comparison_table: ComparisonTableVM | null;
  unable_to_recommend: UnableToRecommendVM | null;
  execution_error: ExecutionErrorVM | null;
  /** 底部统一采集日期提示，由 products.json meta.price_captured_at 直填 */
  price_disclaimer: {
    visible: boolean;                 // 默认首页 false，进入对话后 true
    captured_at: string;              // "2026-11-05"
    text: string;                     // "历史参考价（2026-11-05 采集），仅供参考，实际购买价格以销售平台为准。"
  };
}

export type AgentTurnRequest =
  | {
      action: 'message';
      session_id: string;
      session_epoch: number;
      request_id: string;
      client_requirement_revision: number;
      text: string; // trim 后 1..1000 字符
    }
  | {
      action: 'load_more';
      session_id: string;
      session_epoch: number;
      request_id: string;
      client_requirement_revision: number;
    }
  | {
      action: 'compare';
      session_id: string;
      session_epoch: number;
      request_id: string;
      client_requirement_revision: number;
      sku_ids: string[]; // 服务端二次校验：必须 2..3 个且全部属于 current_batch_sku_ids
    }
  | {
      action: 'retry';
      session_id: string;
      session_epoch: number;
      request_id: string;
      client_requirement_revision: number;
      failed_request_id: string;
    };
