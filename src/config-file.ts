import fs from "node:fs";
import path from "node:path";

export const STACKMEM_CONFIG_FILENAME = ".stackmem.json";

export interface StackmemConfig {
  ignore: string[];
  tokenBudget: number;
  decayLambda: number;
  captureTypes: string[];
  minQualityScore: number;
  localOnly: boolean;
  // When false, hook-captured memories skip the suggested-review queue
  // and are permanent immediately — see cmdSave's `source === "hook"`
  // suggested-flag logic in src/cli.ts. Set by `cm init --wizard`'s
  // "Enable suggested memory review?" prompt.
  suggestedReview: boolean;
  // Phase 2, Item 6: when set, the memory budget scales with the actual
  // model's context window (15% of it, via effectiveTokenBudget) instead
  // of the flat `tokenBudget` above — so memories never eat an outsized
  // share of a small-context model's window, or an unnecessarily tiny
  // share of a huge one.
  modelContextWindow: number | null;
}

export const DEFAULT_STACKMEM_CONFIG: StackmemConfig = {
  ignore: [],
  tokenBudget: 2000,
  decayLambda: 0.05,
  captureTypes: ["decision", "constraint", "discovery", "rejection", "convention", "gotcha"],
  minQualityScore: 0.3,
  localOnly: false,
  suggestedReview: true,
  modelContextWindow: null,
};

// Phase 2, Item 6: known model context windows, used by `cm context
// --model <name>` and by modelContextWindow in .stackmem.json. Budget is
// always 15% of the window — kept here instead of computed per-lookup so
// the table reads the same way the user wrote it in the plan.
export const MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  "claude-3-5-sonnet": 200_000,
  "claude-3-opus": 200_000,
  "gpt-4o": 128_000,
  "gemini-1.5-pro": 1_000_000,
};

export const MODEL_BUDGET_FRACTION = 0.15;
// "default: 2000 (conservative)" — used by `cm context --model <name>`
// when <name> isn't in the table above, and anywhere modelContextWindow
// is null.
export const DEFAULT_MODEL_BUDGET = 2000;

export function budgetForContextWindow(contextWindow: number): number {
  return Math.round(contextWindow * MODEL_BUDGET_FRACTION);
}

// Resolves a model NAME (not a raw window size) to a budget — the lookup
// table's values are "for the record" exact (e.g. claude-3-5-sonnet's
// 200000 -> 30000 is quoted directly in the plan this implements), so
// known names use a pre-rounded table value rather than recomputing from
// MODEL_BUDGET_FRACTION and risking float drift from the quoted numbers.
const KNOWN_MODEL_BUDGETS: Record<string, number> = {
  "claude-3-5-sonnet": 30_000,
  "claude-3-opus": 30_000,
  "gpt-4o": 19_200,
  "gemini-1.5-pro": 150_000,
};

export function budgetForModel(modelName: string): number {
  return KNOWN_MODEL_BUDGETS[modelName] ?? DEFAULT_MODEL_BUDGET;
}

// The budget cm start/cm context actually use: modelContextWindow (if
// set) takes priority over the flat tokenBudget field, since the whole
// point of setting it is to scale the budget off the real model window
// instead of a fixed number.
export function effectiveTokenBudget(config: StackmemConfig): number {
  if (config.modelContextWindow != null) {
    return budgetForContextWindow(config.modelContextWindow);
  }
  return config.tokenBudget;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

// Every field is independently optional — a partial or malformed
// .stackmem.json falls back to the default for whichever fields it got
// wrong, rather than failing the whole read.
function mergeWithDefaults(parsed: unknown): StackmemConfig {
  const raw = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;

  return {
    ignore: isStringArray(raw.ignore) ? raw.ignore : DEFAULT_STACKMEM_CONFIG.ignore,
    tokenBudget:
      typeof raw.tokenBudget === "number" && raw.tokenBudget > 0
        ? raw.tokenBudget
        : DEFAULT_STACKMEM_CONFIG.tokenBudget,
    decayLambda:
      typeof raw.decayLambda === "number" && raw.decayLambda > 0
        ? raw.decayLambda
        : DEFAULT_STACKMEM_CONFIG.decayLambda,
    captureTypes: isStringArray(raw.captureTypes) ? raw.captureTypes : DEFAULT_STACKMEM_CONFIG.captureTypes,
    minQualityScore:
      typeof raw.minQualityScore === "number"
        ? raw.minQualityScore
        : DEFAULT_STACKMEM_CONFIG.minQualityScore,
    localOnly: typeof raw.localOnly === "boolean" ? raw.localOnly : DEFAULT_STACKMEM_CONFIG.localOnly,
    suggestedReview:
      typeof raw.suggestedReview === "boolean" ? raw.suggestedReview : DEFAULT_STACKMEM_CONFIG.suggestedReview,
    modelContextWindow:
      typeof raw.modelContextWindow === "number" && raw.modelContextWindow > 0
        ? raw.modelContextWindow
        : DEFAULT_STACKMEM_CONFIG.modelContextWindow,
  };
}

// Reads .stackmem.json from `projectRoot` (defaulting to cwd). Missing
// file, unreadable file, or invalid JSON all fall back to defaults
// silently — a config file is an optimization, never a hard requirement.
export function readStackmemConfig(projectRoot: string = process.cwd()): StackmemConfig {
  const configPath = path.join(projectRoot, STACKMEM_CONFIG_FILENAME);

  if (!fs.existsSync(configPath)) {
    return { ...DEFAULT_STACKMEM_CONFIG };
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    return mergeWithDefaults(parsed);
  } catch {
    return { ...DEFAULT_STACKMEM_CONFIG };
  }
}

export function defaultConfigFileContents(): string {
  return JSON.stringify(DEFAULT_STACKMEM_CONFIG, null, 2) + "\n";
}

// Minimal glob support for the `ignore` list: a trailing "/" matches a
// directory name anywhere in the path (like "dist/" already does
// elsewhere in the hook's own skip list); "*" matches any run of
// characters. Everything else is an exact match against the basename or
// full path. Deliberately not a real glob engine — just enough for the
// documented ignore patterns ("dist/", "migrations/", "*.generated.*").
export function matchesIgnorePattern(filePath: string, pattern: string): boolean {
  const baseName = filePath.split("/").pop() ?? filePath;

  if (pattern.endsWith("/")) {
    const dirName = pattern.slice(0, -1);
    return filePath.split("/").includes(dirName);
  }

  if (pattern.includes("*")) {
    const regex = new RegExp(
      "^" + pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$"
    );
    return regex.test(baseName) || regex.test(filePath);
  }

  return filePath === pattern || baseName === pattern;
}

export function isIgnoredByConfig(filePath: string, config: StackmemConfig): boolean {
  return config.ignore.some((pattern) => matchesIgnorePattern(filePath, pattern));
}
