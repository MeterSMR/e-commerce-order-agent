import type { DimensionCheckResult, GameRuleTier, ProductItem, SingleGameSuitabilityEval } from '@/lib/types';
import { checkBounds, combineChecks } from './hard-constraints';

function minimum(label: string, value: number | null, threshold: number | null): DimensionCheckResult {
  return threshold === null
    ? { status: 'UNKNOWN', reason: label + '缺少档位基准' }
    : checkBounds(label, value, threshold, null);
}

function checkOs(specs: ProductItem['specs']): DimensionCheckResult {
  if (specs.os_family === 'macos' || specs.os_family === 'harmonyos' || specs.os_64bit === false) {
    return { status: 'FAIL', reason: '不是受支持的 64 位 Windows 系统' };
  }
  if (specs.os_family === 'other') {
    const reason = specs.os_64bit === true ? '无法确认 Windows 版本' : '无法确认 Windows 版本及系统是否为 64 位';
    return { status: 'UNKNOWN', reason };
  }
  if (specs.os_64bit !== true) {
    const version = specs.os_family === 'windows_10' ? 'Windows 10' : 'Windows 11';
    return { status: 'UNKNOWN', reason: `已标注 ${version}，仅无法确认系统是否为 64 位` };
  }
  return { status: 'PASS', reason: '符合 Windows 10 / 11 64 位要求' };
}

export function evaluateSingleGameSuitability(sku: ProductItem, tier: GameRuleTier): SingleGameSuitabilityEval {
  const s = sku.specs;
  const b = sku.benchmarks;
  const t = tier.requirements;
  const noDgpu: DimensionCheckResult = { status: 'FAIL', reason: '该配置未配备独立显卡' };
  const gpuScore = b.gpu_match_status === 'matched' && (b.gpu_reference_type === 'laptop_dgpu' || b.gpu_reference_type === 'desktop_or_mobile_dgpu') ? b.g3d_mark : null;
  const dimensions = {
    os: checkOs(s),
    cpu: minimum('处理器参考性能', b.cpu_match_status === 'matched' ? b.cpu_mark : null, t.cpu_mark_min),
    gpu: s.is_dgpu ? minimum('独显参考性能', gpuScore, t.g3d_mark_min) : noDgpu,
    vram: t.vram_gb_min === null ? { status: 'PASS' as const, reason: '该档位未单列显存门槛' }
      : s.is_dgpu ? minimum('独立显存', s.vram_gb, t.vram_gb_min) : noDgpu,
    ram: minimum('内存', s.ram_gb, t.ram_gb_min),
    storage: minimum('标称存储容量', s.storage_gb, t.storage_gb_min),
  };
  const keys = Object.keys(dimensions) as Array<keyof typeof dimensions>;
  return {
    game_id: tier.game_id, tier_id: tier.tier_id, tier_name: tier.tier_name,
    overall: combineChecks(keys.map(k => dimensions[k].status)), dimensions,
    fail_dimensions: keys.filter(k => dimensions[k].status === 'FAIL'),
    unknown_dimensions: keys.filter(k => dimensions[k].status === 'UNKNOWN'),
    project_adopted_notes: [...tier.project_adopted_notes], advisory_notes: [...tier.advisory_notes],
  };
}
