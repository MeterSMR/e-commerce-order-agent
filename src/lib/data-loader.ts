import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { GameRulesFile, ProductCatalogFile } from "./types";

// Both files are generated and validated offline. An unsuccessful read is never cached.
function readRuntimeFile<T>(filename: string): T {
  return JSON.parse(readFileSync(path.join(process.cwd(), "data", "runtime", filename), "utf8")) as T;
}

let catalog: ProductCatalogFile | undefined;
let rules: GameRulesFile | undefined;

export function loadProducts(): ProductCatalogFile {
  return catalog ??= readRuntimeFile<ProductCatalogFile>("products.json");
}

export function loadGameRules(): GameRulesFile {
  return rules ??= readRuntimeFile<GameRulesFile>("game-rules.json");
}
