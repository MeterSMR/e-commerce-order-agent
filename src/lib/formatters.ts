import type { ProductItem, ProductPrice, ProductSpecs } from "./types";

export function formatDisplayName(item: Pick<ProductItem, "brand" | "model_name">): string {
  return item.model_name.startsWith(item.brand) ? item.model_name : `${item.brand} ${item.model_name}`;
}

export function formatPrice({ price_min_cny: min, price_max_cny: max }: ProductPrice): string {
  if (min === null || max === null || min <= 0 || max < min) return "参考价未知";
  const range = min === max ? min.toLocaleString("zh-CN") : `${min.toLocaleString("zh-CN")}–${max.toLocaleString("zh-CN")}`;
  return `¥${range}（参考价）`;
}

export function formatRam(gb: number | null): string {
  return gb === null ? "未知" : `${gb}GB`;
}

export function formatStorage(gb: number | null): string {
  if (gb !== null && gb >= 1000 && gb % 1000 === 0) return `${gb / 1000}TB`;
  return formatRam(gb);
}

export function formatWeight(kg: number | null): string {
  return kg === null ? "未知" : `${kg}kg`;
}

export function formatScreen(specs: ProductSpecs): string {
  const size = specs.screen_size_in === null ? "未知" : `${specs.screen_size_in}英寸`;
  const refresh = specs.refresh_hz === null ? "未知" : `${specs.refresh_hz}Hz`;
  return [size, specs.screen_resolution ?? "未知", refresh].join(" / ");
}

export function formatGpu(specs: ProductSpecs): string {
  const vram = specs.vram_gb === null ? specs.vram_raw ?? "显存未知" : `${specs.vram_gb}GB 显存`;
  return `${specs.gpu_model}（${vram}）`;
}
