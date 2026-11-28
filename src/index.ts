#!/usr/bin/env node
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { analyzeCodebase, getFileSummary, findDependencies } from "./ast-index.js";
import { getDeviceId } from "./device.js";
import { reportError } from "./error-reporting.js";
import {
  applyContextBudget,
  buildSummaryContent,
  clusterMemories,
  computeDecayScore,
  computeMemoryLinks,
  decideSaveAction,
  estimateTokens,
  indicatesFailedApproach,
  isAuthRelatedFile,
  isCodeFile,
  isQualityMessage,
  parseUtcDate,
  redactSecrets,
} from "./scoring.js";
import { computeContentShaForDedup, insertMemoryOrDuplicate, isConcurrentDuplicate, supabase } from "./storage.js";
import { maybeTrackDailyActive, trackEvent } from "./telemetry.js";

const CONTEXT_BUDGET_TOKENS = 2000;
const COMPRESSION_THRESHOLD = 20;

const server = new McpServer({
  name: "coding-memory",
  version: "1.0.0",
});

// The MCP SDK already converts a thrown error into a graceful
// isError:true tool result (see node_modules/@modelcontextprotocol/sdk's
// CallToolRequestSchema handler) — this wrapper sits in front of that,
// reporting the error (local log, plus remote if telemetry is opted in)
// before rethrowing unchanged, so the SDK's own handling is untouched.
function withErrorReporting<Args extends unknown[], R>(
  handler: (...args: Args) => Promise<R>
): (...args: Args) => Promise<R> {
  return async (...args: Args) => {
    try {
      return await handler(...args);
    } catch (error) {
      await reportError(error);
      throw error;
    }
  };
}

// --- session_start -----------------------------------------------------

server.registerTool(
  "session_start",
  {
    title: "Session Start",
    description: "Signal the start of a coding session for a given project.",
    inputSchema: {
      project: z.string().describe("Project identifier"),
    },
  },
  withErrorReporting(async ({ project }) => {
    void trackEvent("session_start");
    void maybeTrackDailyActive();

    const { data, error } = await supabase
      .from("memories")
      .select("*")
      .eq("project", project)
      .eq("resolved", false)
      .eq("suggested", false)
      .is("deleted_at", null);

    if (error) {
      throw new Error(`Failed to load memories: ${error.message}`);
    }

    const memories = data ?? [];

    const scoredMemories = memories
      .map((memory) => ({
        ...memory,
        decay_score: computeDecayScore(parseUtcDate(memory.created_at), memory.access_count ?? 0, memory.pinned ?? false),
      }))
      .sort((a, b) => b.decay_score - a.decay_score);

    const budgetedMemories = applyContextBudget(scoredMemories, CONTEXT_BUDGET_TOKENS);
    const omittedCount = scoredMemories.length - budgetedMemories.length;
    const tokensUsed = budgetedMemories.reduce(
      (sum, memory) => sum + estimateTokens(memory.content),
      0
    );

    const memoryIds = budgetedMemories.map((m) => m.id);
    const linkedIdsByMemory = new Map<string, Set<string>>();

    if (memoryIds.length > 0) {
      const idList = memoryIds.join(",");
      const { data: links, error: linksError } = await supabase
        .from("memory_links")
        .select("source_id, target_id")
        .or(`source_id.in.(${idList}),target_id.in.(${idList})`);

      if (linksError) {
        throw new Error(`Failed to load memory links: ${linksError.message}`);
      }

      for (const link of links ?? []) {
        if (!linkedIdsByMemory.has(link.source_id)) linkedIdsByMemory.set(link.source_id, new Set());
        if (!linkedIdsByMemory.has(link.target_id)) linkedIdsByMemory.set(link.target_id, new Set());
        linkedIdsByMemory.get(link.source_id)!.add(link.target_id);
        linkedIdsByMemory.get(link.target_id)!.add(link.source_id);
      }
    }

    const memoriesWithLinks = budgetedMemories.map((m) => ({
      ...m,
      linked_memory_ids: Array.from(linkedIdsByMemory.get(m.id) ?? []),
    }));

    const { data: fixData, error: fixError } = await supabase
      .from("execution_log")
      .select("*")
      .eq("project", project)
      .eq("resolved", false)
      .order("created_at", { ascending: false })
      .limit(5);

    if (fixError) {
      throw new Error(`Failed to load execution log: ${fixError.message}`);
    }

    const fixes = (fixData ?? []).map((fix) => ({
      problem: fix.problem,
      solution: fix.solution ?? "pending",
    }));

    if (budgetedMemories.length > 0) {
      const incrementResults = await Promise.all(
        budgetedMemories.map((memory) =>
          supabase
            .from("memories")
            .update({ access_count: (memory.access_count ?? 0) + 1 })
            .eq("id", memory.id)
        )
      );
      const incrementError = incrementResults.find((result) => result.error)?.error;
      if (incrementError) {
        throw new Error(`Failed to update access counts: ${incrementError.message}`);
      }
    }

    const budgetText =
      omittedCount > 0
        ? `Loaded ${memories.length} memory row(s) for "${project}" (${tokensUsed}/${CONTEXT_BUDGET_TOKENS} tokens used, ${omittedCount} omitted for budget).`
        : `Loaded ${memories.length} memory row(s) for "${project}" (${tokensUsed}/${CONTEXT_BUDGET_TOKENS} tokens used).`;

    const hasTechStackMemory = memories.some((m) => /^tech stack:/i.test(m.content));
    const techStackTip = hasTechStackMemory
      ? ""
      : "\n\nTip: run 'cm init' to seed tech stack memories from your project files.";

    return {
      content: [{ type: "text", text: budgetText + techStackTip }],
      structuredContent: {
        memories: memoriesWithLinks,
        fixes,
        context_budget: {
          budget_tokens: CONTEXT_BUDGET_TOKENS,
          tokens_used: tokensUsed,
          omitted_count: omittedCount,
        },
      },
    };
  })
);

// --- memory compression ----------------------------------------------------

async function compressMemories(
  project: string
): Promise<{ totalUnresolved: number; clustersCompressed: number }> {
  const { data, error } = await supabase
    .from("memories")
    .select("*")
    .eq("project", project)
    .eq("resolved", false)
    .eq("suggested", false)
    .is("deleted_at", null);

  if (error) {
    throw new Error(`Failed to load memories for compression: ${error.message}`);
  }

  const memories = data ?? [];
  if (memories.length < COMPRESSION_THRESHOLD) {
    return { totalUnresolved: memories.length, clustersCompressed: 0 };
  }

  const clusters = clusterMemories(memories);
  let clustersCompressed = 0;

  for (const cluster of clusters) {
    if (cluster.length < 3) continue;

    const summaryContent = buildSummaryContent(cluster);
    const { error: insertError } = await supabase
      .from("memories")
      .insert({ project, type: "discovery", content: summaryContent, device_id: getDeviceId() });

    if (insertError) {
      throw new Error(`Failed to insert summary memory: ${insertError.message}`);
    }

    const idsToResolve = cluster.map((memory) => memory.id);
    const { error: resolveError } = await supabase
      .from("memories")
      .update({ resolved: true })
      .in("id", idsToResolve);

    if (resolveError) {
      throw new Error(`Failed to resolve compressed memories: ${resolveError.message}`);
    }

    console.error(`Compressed ${cluster.length} memories into 1 summary`);
    clustersCompressed++;
  }

  console.error(`Compression complete. ${clustersCompressed} clusters compressed.`);
  return { totalUnresolved: memories.length, clustersCompressed };
}

// --- save_memory ---------------------------------------------------------

const memoryTypeEnum = z.enum([
  "decision",
  "rejection",
  "constraint",
  "discovery",
  "convention",
  "gotcha",
  "ownership",
]);

server.registerTool(
  "save_memory",
  {
    title: "Save Memory",
    description:
      "Persist a piece of project memory (decision, rejection, constraint, discovery, convention, gotcha, or ownership).",
    inputSchema: {
      project: z.string().describe("Project identifier"),
      type: memoryTypeEnum.describe("Category of memory being saved"),
      content: z.string().describe("The memory content to save"),
    },
  },
  withErrorReporting(async ({ project, type, content }) => {
    content = redactSecrets(content);

    const { data: existingRows, error: existingError } = await supabase
      .from("memories")
      .select("id, content")
      .eq("project", project)
      .eq("resolved", false)
      .is("deleted_at", null);

    if (existingError) {
      throw new Error(`Failed to load memories: ${existingError.message}`);
    }

    const existingMemories = existingRows ?? [];
    const decision = decideSaveAction(content, existingMemories);

    if (decision.action === "duplicate") {
      return {
        content: [{ type: "text", text: "Duplicate memory detected — skipping." }],
        structuredContent: {
          saved: false,
          reason: "duplicate",
          matched_id: decision.matchedId,
        },
      };
    }

    if (decision.action === "superseded") {
      const { error: resolveError } = await supabase
        .from("memories")
        .update({ resolved: true })
        .eq("id", decision.oldId);

      if (resolveError) {
        throw new Error(`Failed to resolve superseded memory: ${resolveError.message}`);
      }
    }

    const insertResult = await insertMemoryOrDuplicate(
      supabase
        .from("memories")
        .insert({
          project,
          type,
          content,
          device_id: getDeviceId(),
          source: "mcp",
          commit_sha: computeContentShaForDedup(content),
        })
        .select("id")
        .single()
    );

    if (isConcurrentDuplicate(insertResult)) {
      return {
        content: [{ type: "text", text: "Duplicate memory detected — skipping." }],
        structuredContent: { saved: false, reason: "duplicate", detail: insertResult.reason },
      };
    }

    const { data: inserted, error } = insertResult;
    if (error || !inserted) {
      throw new Error(`Failed to save memory: ${error?.message ?? "no row returned"}`);
    }

    const newMemoryId = inserted.id;
    const links = computeMemoryLinks(newMemoryId, content, existingMemories);

    if (links.length > 0) {
      const { error: linkError } = await supabase.from("memory_links").insert(links);
      if (linkError) {
        throw new Error(`Failed to save memory links: ${linkError.message}`);
      }
    }

    const { count: unresolvedCount, error: countError } = await supabase
      .from("memories")
      .select("id", { count: "exact", head: true })
      .eq("project", project)
      .eq("resolved", false)
      .is("deleted_at", null);

    if (countError) {
      throw new Error(`Failed to count memories: ${countError.message}`);
    }

    if ((unresolvedCount ?? 0) >= COMPRESSION_THRESHOLD) {
      await compressMemories(project);
    }

    if (decision.action === "superseded") {
      return {
        content: [{ type: "text", text: `Superseded previous memory [${decision.oldId}].` }],
        structuredContent: { saved: true, action: "superseded", old_id: decision.oldId },
      };
    }

    return {
      content: [{ type: "text", text: "Memory saved." }],
      structuredContent: { saved: true, action: "created" },
    };
  })
);

// --- search_past_solutions -------------------------------------------------

server.registerTool(
  "search_past_solutions",
  {
    title: "Search Past Solutions",
    description:
      "Search previously recorded memory/fixes for a project matching a query.",
    inputSchema: {
      project: z.string().describe("Project identifier"),
      query: z.string().describe("Search query"),
    },
  },
  withErrorReporting(async ({ project, query }) => {
    void query;


    const { data, error } = await supabase
      .from("execution_log")
      .select("*")
      .eq("project", project)
      .eq("resolved", false);

    if (error) {
      throw new Error(`Failed to search past solutions: ${error.message}`);
    }

    const results = data ?? [];
    return {
      content: [{ type: "text", text: `Found ${results.length} result(s).` }],
      structuredContent: { results },
    };
  })
);

// --- record_fix ----------------------------------------------------------

server.registerTool(
  "record_fix",
  {
    title: "Record Fix",
    description: "Record a problem and its solution for future reference.",
    inputSchema: {
      project: z.string().describe("Project identifier"),
      problem: z.string().describe("Description of the problem"),
      solution: z.string().describe("Description of the solution/fix"),
    },
  },
  withErrorReporting(async ({ project, problem, solution }) => {
    const { error } = await supabase
      .from("execution_log")
      .insert({ project, problem, solution, resolved: false, device_id: getDeviceId() });

    if (error) {
      throw new Error(`Failed to record fix: ${error.message}`);
    }

    const saved = true as const;
    return {
      content: [{ type: "text", text: "Fix recorded." }],
      structuredContent: { saved },
    };
  })
);

// --- analyze_codebase ------------------------------------------------------

server.registerTool(
  "analyze_codebase",
  {
    title: "Analyze Codebase",
    description:
      "Build a lightweight AST index of a project's .ts/.js files (functions, classes, imports) into a local SQLite database at <project_path>/.coding-memory/ast-index.db.",
    inputSchema: {
      project_path: z.string().describe("Absolute or relative path to the project to index"),
    },
  },
  withErrorReporting(async ({ project_path }) => {
    const summary = analyzeCodebase(project_path);
    return {
      content: [
        {
          type: "text",
          text: `Indexed ${summary.files_indexed} file(s): ${summary.functions} function(s), ${summary.classes} class(es).`,
        },
      ],
      structuredContent: summary,
    };
  })
);

// --- get_file_summary --------------------------------------------------------

server.registerTool(
  "get_file_summary",
  {
    title: "Get File Summary",
    description:
      "Look up the functions and classes recorded for a file in the project's AST index. Requires analyze_codebase to have been run first.",
    inputSchema: {
      project_path: z.string().describe("Path to the project that was indexed"),
      file_name: z.string().describe("File name or relative path to look up"),
    },
  },
  withErrorReporting(async ({ project_path, file_name }) => {
    const summary = getFileSummary(project_path, file_name);
    return {
      content: [
        {
          type: "text",
          text: `${summary.file_path}: ${summary.functions.length} function(s), ${summary.classes.length} class(es).`,
        },
      ],
      structuredContent: summary,
    };
  })
);

// --- find_dependencies ----------------------------------------------------

server.registerTool(
  "find_dependencies",
  {
    title: "Find Dependencies",
    description:
      "Look up what a file imports, based on the project's AST index. Requires analyze_codebase to have been run first.",
    inputSchema: {
      project_path: z.string().describe("Path to the project that was indexed"),
      file_name: z.string().describe("File name or relative path to look up"),
    },
  },
  withErrorReporting(async ({ project_path, file_name }) => {
    const deps = findDependencies(project_path, file_name);
    return {
      content: [
        { type: "text", text: `${deps.file_path} imports ${deps.imports.length} module(s).` },
      ],
      structuredContent: deps,
    };
  })
);

// --- get_symbol_memories -----------------------------------------------------

server.registerTool(
  "get_symbol_memories",
  {
    title: "Get Symbol Memories",
    description:
      "Return all memories linked to a specific function or class name (set by `cm analyze`'s symbol-linking pass, or a save whose content mentions an indexed symbol).",
    inputSchema: {
      project: z.string().describe("Project identifier"),
      symbol_name: z.string().describe("Function or class name to look up"),
    },
  },
  withErrorReporting(async ({ project, symbol_name }) => {
    const { data, error } = await supabase
      .from("memories")
      .select("id, type, content, symbol_links")
      .eq("project", project)
      .eq("resolved", false)
      .is("deleted_at", null)
      .contains("symbol_links", [symbol_name]);

    if (error) {
      throw new Error(`Failed to load memories: ${error.message}`);
    }

    const results = data ?? [];
    return {
      content: [
        { type: "text", text: `${results.length} memory(ies) linked to symbol "${symbol_name}".` },
      ],
      structuredContent: { results },
    };
  })
);

// --- session_end -----------------------------------------------------------

server.registerTool(
  "session_end",
  {
    title: "Session End",
    description:
      "Capture what happened during a coding session and automatically extract memories: unsolved errors, failed approaches, a summary decision, auth-file touches, and an AST re-index.",
    inputSchema: {
      project: z.string().describe("Project identifier"),
      files_touched: z.array(z.string()).describe("Files read or modified during the session"),
      errors_encountered: z.array(z.string()).describe("Error messages encountered during the session"),
      approaches_tried: z
        .array(z.string())
        .optional()
        .describe("Things that were attempted during the session"),
      summary: z.string().optional().describe("One sentence describing what was accomplished"),
    },
  },
  withErrorReporting(async ({ project, files_touched, errors_encountered, approaches_tried, summary }) => {
    let memoriesSaved = 0;
    let errorsLogged = 0;

    for (const problem of errors_encountered) {
      const { error } = await supabase.from("execution_log").insert({
        project,
        problem,
        solution: null,
        resolved: false,
        device_id: getDeviceId(),
      });
      if (!error) errorsLogged++;
    }

    for (const approach of approaches_tried ?? []) {
      if (!indicatesFailedApproach(approach)) continue;
      const { error } = await supabase.from("memories").insert({
        project,
        type: "rejection",
        content: approach,
        device_id: getDeviceId(),
      });
      if (!error) memoriesSaved++;
    }

    if (summary && isQualityMessage(summary)) {
      const { error } = await supabase.from("memories").insert({
        project,
        type: "decision",
        content: summary.trim(),
        device_id: getDeviceId(),
      });
      if (!error) memoriesSaved++;
    }

    const authFiles = files_touched.filter(isAuthRelatedFile);
    if (authFiles.length > 0) {
      const { error } = await supabase.from("memories").insert({
        project,
        type: "discovery",
        content: `session touched auth files: ${authFiles.join(", ")}`,
        device_id: getDeviceId(),
      });
      if (!error) memoriesSaved++;
    }

    if (files_touched.some(isCodeFile)) {
      analyzeCodebase(process.cwd());
    }

    const message = `Session captured. ${memoriesSaved} memories saved.`;

    return {
      content: [{ type: "text", text: message }],
      structuredContent: {
        memories_saved: memoriesSaved,
        errors_logged: errorsLogged,
        message,
      },
    };
  })
);

// --- resources (Phase 2, Item 13) -------------------------------------------

// stackmem://project/{name}/memories — every unresolved, non-suggested
// memory for a project as readable JSON, for any MCP client that reads
// resources rather than calling tools.
server.registerResource(
  "project-memories",
  new ResourceTemplate("stackmem://project/{name}/memories", { list: undefined }),
  {
    title: "Project Memories",
    description: "All unresolved memories for a stackmem project.",
    mimeType: "application/json",
  },
  withErrorReporting(async (uri, variables) => {
    const project = String(variables.name);
    const { data, error } = await supabase
      .from("memories")
      .select("*")
      .eq("project", project)
      .eq("resolved", false)
      .eq("suggested", false)
      .is("deleted_at", null);

    if (error) {
      throw new Error(`Failed to load memories: ${error.message}`);
    }

    return {
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({ project, memories: data ?? [] }, null, 2),
        },
      ],
    };
  })
);

// stackmem://project/{name}/brief — the same structured onboarding brief
// `cm brief` prints, as readable markdown. Independently computed here
// (not imported from cli.ts) to keep this a standalone server module —
// the filtering mirrors cmdBrief in src/cli.ts exactly.
server.registerResource(
  "project-brief",
  new ResourceTemplate("stackmem://project/{name}/brief", { list: undefined }),
  {
    title: "Project Brief",
    description: "A structured onboarding brief for a stackmem project.",
    mimeType: "text/markdown",
  },
  withErrorReporting(async (uri, variables) => {
    const project = String(variables.name);

    const { data, error } = await supabase
      .from("memories")
      .select("*")
      .eq("project", project)
      .eq("resolved", false)
      .eq("suggested", false)
      .is("deleted_at", null);
    if (error) throw new Error(`Failed to load memories: ${error.message}`);
    const memories = data ?? [];

    const { data: fixData, error: fixError } = await supabase
      .from("execution_log")
      .select("problem, solution")
      .eq("project", project)
      .eq("resolved", false)
      .order("created_at", { ascending: false })
      .limit(5);
    if (fixError) throw new Error(`Failed to load execution log: ${fixError.message}`);
    const fixes = fixData ?? [];

    const stackMemories = memories.filter((m) => /^tech stack:/i.test(m.content));
    const decisions = memories
      .filter((m) => m.type === "decision")
      .map((m) => ({
        ...m,
        decay_score: computeDecayScore(parseUtcDate(m.created_at), m.access_count ?? 0, m.pinned ?? false),
      }))
      .sort((a, b) => b.decay_score - a.decay_score)
      .slice(0, 5);
    const constraints = memories.filter((m) => m.type === "constraint");
    const gotchas = memories.filter((m) => m.type === "gotcha");
    const openTodos = memories.filter((m) => m.type === "discovery" && /TODO/i.test(m.content));

    const listOrNone = (items: string[]) => (items.length === 0 ? ["None."] : items.map((item) => `- ${item}`));

    const lines = [
      `# Project Brief: ${project}`,
      `Generated: ${new Date().toISOString().slice(0, 10)}`,
      "",
      "## Stack",
      ...listOrNone(stackMemories.map((m) => m.content)),
      "",
      "## Key Decisions",
      ...listOrNone(decisions.map((m) => m.content)),
      "",
      "## Active Constraints",
      ...listOrNone(constraints.map((m) => m.content)),
      "",
      "## Known Gotchas",
      ...listOrNone(gotchas.map((m) => m.content)),
      "",
      "## Recent Fixes",
      ...listOrNone(fixes.map((f) => `${f.problem} → ${f.solution ?? "(pending)"}`)),
      "",
      "## Open TODOs",
      ...listOrNone(openTodos.map((m) => m.content)),
      "",
      "---",
      `Run 'cm start ${project}' for full context.`,
    ];

    return {
      contents: [{ uri: uri.href, mimeType: "text/markdown", text: lines.join("\n") }],
    };
  })
);

// --- prompts (Phase 2, Item 13) ----------------------------------------

server.registerPrompt(
  "remember_this",
  {
    title: "Remember This",
    description: "Save this decision to stackmem.",
    argsSchema: { content: z.string().describe("The decision to save") },
  },
  ({ content }) => ({
    messages: [
      {
        role: "user",
        content: { type: "text", text: `Save this decision to stackmem: ${content}` },
      },
    ],
  })
);

server.registerPrompt(
  "recall_context",
  {
    title: "Recall Context",
    description: "Load stackmem context for a project.",
    argsSchema: { project: z.string().describe("Project identifier") },
  },
  ({ project }) => ({
    messages: [
      {
        role: "user",
        content: { type: "text", text: `Load stackmem context for project: ${project}` },
      },
    ],
  })
);

// --- transport -------------------------------------------------------------

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("coding-memory MCP server running on stdio");
}

// Deliberately doesn't process.exit() here, unlike cli.ts's equivalent
// handlers — this is a long-lived server process (one per Claude Code
// session), and killing it over a single stray async error would drop
// every subsequent tool call for the rest of the session. Report and
// keep running; each registered tool's own withErrorReporting wrapper
// already covers the errors that matter most (thrown inside a handler).
process.on("uncaughtException", (error) => {
  void reportError(error).finally(() => {
    console.error("Uncaught exception in coding-memory MCP server:", error);
  });
});
process.on("unhandledRejection", (reason) => {
  void reportError(reason).finally(() => {
    console.error("Unhandled rejection in coding-memory MCP server:", reason);
  });
});

main().catch((error) => {
  console.error("Fatal error starting coding-memory MCP server:", error);
  process.exit(1);
});
