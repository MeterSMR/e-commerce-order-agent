import "server-only";
import type { BenchmarkSource, BenchmarkSources, ProductCatalogFile } from "@/lib/types";
import labels from "./benchmark-labels.json";

export function isoDate(value: string | null | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value) ? value : null;
}

function describeSnapshot(description: string | undefined, role: string): BenchmarkSource {
  const text = description?.trim() ?? "";
  // An ETL snapshot can carry an explicit date beside a dated source identifier.
  const suffix = text.match(/\s*\((\d{4}-\d{2}-\d{2})\)$/);
  const identifier = (suffix ? text.slice(0, suffix.index) : text).toLowerCase();
  const tokens = identifier.split(/[^a-z0-9]+/);
  const publishers = Object.entries(labels.publishers).filter(([token]) => tokens.includes(token));
  // The undated legacy GPU snapshot's source URLs identify its publisher; no date is documented.
  const alias = Object.entries(labels.legacy_snapshots).find(([snapshot]) => snapshot === identifier);
  const publisher = publishers.length === 1 ? publishers[0]![1] : alias?.[1];
  const embedded = identifier.match(/(?:^|\D)(\d{4})-?(\d{2})-?(\d{2})(?=\D|$)/);
  const date = suffix?.[1] ?? (embedded ? embedded.slice(1).join("-") : null);
  return { name: publisher ? publisher + " " + role : null, snapshot_date: isoDate(date) };
}

export function benchmarkSources(snapshots: ProductCatalogFile["meta"]["source_snapshots"] | null | undefined): BenchmarkSources {
  return {
    laptop_cpu: describeSnapshot(snapshots?.laptop_cpu_csv, "笔记本 CPU 性能榜"),
    desktop_cpu: describeSnapshot(snapshots?.desktop_cpu_xlsx, "台式机 CPU 性能榜"),
    gpu: describeSnapshot(snapshots?.gpu_csv, "显卡性能榜"),
  };
}
