import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import Parser from "tree-sitter";
import TreeSitterTypeScript from "tree-sitter-typescript";
import TreeSitterJavaScript from "tree-sitter-javascript";
import TreeSitterPython from "tree-sitter-python";
import TreeSitterGo from "tree-sitter-go";
import TreeSitterRust from "tree-sitter-rust";
import TreeSitterJava from "tree-sitter-java";

const TypeScript = TreeSitterTypeScript.typescript;
const TSX = TreeSitterTypeScript.tsx;

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".turbo",
  "coverage",
  ".coding-memory",
  "target", // Rust/Java build output
  "vendor", // Go vendored deps
  "__pycache__",
  ".venv",
  "venv",
]);

// Phase 2, Item 5: Tree-Sitter language expansion. Each extension maps to
// one of these; everything else is skipped by walkProjectFiles below.
type LanguageId = "typescript" | "tsx" | "javascript" | "python" | "go" | "rust" | "java";

function detectLanguage(filePath: string): LanguageId | null {
  if (filePath.endsWith(".d.ts")) return null;
  if (filePath.endsWith(".tsx")) return "tsx";
  if (filePath.endsWith(".ts")) return "typescript";
  if (filePath.endsWith(".jsx") || filePath.endsWith(".js")) return "javascript";
  if (filePath.endsWith(".py")) return "python";
  if (filePath.endsWith(".go")) return "go";
  if (filePath.endsWith(".rs")) return "rust";
  if (filePath.endsWith(".java")) return "java";
  return null;
}

const FUNCTION_NODE_TYPES = new Set([
  "function_declaration",
  "function_expression",
  "generator_function_declaration",
  "generator_function",
  "method_definition",
]);

interface SymbolOccurrence {
  name: string;
  line: number;
}

interface FileExtraction {
  relativePath: string;
  functions: SymbolOccurrence[];
  classes: SymbolOccurrence[];
  imports: string[];
}

function getDbPath(projectPath: string): string {
  return path.join(projectPath, ".coding-memory", "ast-index.db");
}

function openDb(projectPath: string): Database.Database {
  const dbDir = path.join(projectPath, ".coding-memory");
  fs.mkdirSync(dbDir, { recursive: true });
  const db = new Database(getDbPath(projectPath));
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_path TEXT NOT NULL UNIQUE,
      file_name TEXT NOT NULL,
      indexed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS functions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      line INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS classes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      line INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      source TEXT NOT NULL
    );
  `);
  // Phase 2, Item 4: `line` is new — CREATE TABLE IF NOT EXISTS above only
  // takes effect for a brand-new db file, so an index built before this
  // change needs the column added in place. Ignored if it already exists.
  for (const table of ["functions", "classes"]) {
    try {
      db.exec(`ALTER TABLE ${table} ADD COLUMN line INTEGER NOT NULL DEFAULT 0`);
    } catch {
      // Column already exists.
    }
  }
  return db;
}

function walkProjectFiles(projectPath: string): string[] {
  const results: string[] = [];

  function walk(dir: string) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        if (detectLanguage(entry.name) !== null) {
          results.push(path.join(dir, entry.name));
        }
      }
    }
  }

  walk(projectPath);
  return results;
}

function nameOfNode(node: Parser.SyntaxNode | null): string | null {
  if (!node) return null;
  return node.text;
}

function extractIdentifierFromLhs(node: Parser.SyntaxNode): string | null {
  // For `const foo = () => {}` / `const foo = function () {}`, the
  // enclosing variable_declarator's `name` field holds the identifier.
  if (node.type === "identifier") return node.text;
  return null;
}

// tree-sitter's startPosition.row is 0-indexed — +1 to match the
// 1-indexed line numbers every editor and `cm why`'s file_paths display.
function lineOf(node: Parser.SyntaxNode): number {
  return node.startPosition.row + 1;
}

interface Extraction {
  functions: SymbolOccurrence[];
  classes: SymbolOccurrence[];
  imports: string[];
}

function extractJsTs(sourceCode: string, language: unknown): Extraction {
  const parser = new Parser();
  parser.setLanguage(language);
  const tree = parser.parse(sourceCode);

  const functions: SymbolOccurrence[] = [];
  const classes: SymbolOccurrence[] = [];
  const imports: string[] = [];

  function visit(node: Parser.SyntaxNode) {
    switch (node.type) {
      case "function_declaration":
      case "generator_function_declaration": {
        const name = nameOfNode(node.childForFieldName("name"));
        if (name) functions.push({ name, line: lineOf(node) });
        break;
      }
      case "method_definition": {
        const name = nameOfNode(node.childForFieldName("name"));
        if (name) functions.push({ name, line: lineOf(node) });
        break;
      }
      case "function_expression":
      case "generator_function":
      case "arrow_function": {
        const declaredName = nameOfNode(node.childForFieldName("name"));
        if (declaredName) {
          functions.push({ name: declaredName, line: lineOf(node) });
        } else if (node.parent?.type === "variable_declarator") {
          const lhs = extractIdentifierFromLhs(node.parent.childForFieldName("name")!);
          if (lhs) functions.push({ name: lhs, line: lineOf(node.parent) });
        }
        break;
      }
      case "class_declaration":
      case "class": {
        const name = nameOfNode(node.childForFieldName("name"));
        if (name) {
          classes.push({ name, line: lineOf(node) });
        } else if (node.parent?.type === "variable_declarator") {
          const lhs = extractIdentifierFromLhs(node.parent.childForFieldName("name")!);
          if (lhs) classes.push({ name: lhs, line: lineOf(node.parent) });
        }
        break;
      }
      case "import_statement": {
        const source = node.childForFieldName("source");
        if (source) imports.push(source.text.replace(/^['"]|['"]$/g, ""));
        break;
      }
      case "call_expression": {
        const fn = node.childForFieldName("function");
        if (fn?.type === "identifier" && fn.text === "require") {
          const args = node.childForFieldName("arguments");
          const firstArg = args?.namedChild(0);
          if (firstArg?.type === "string") {
            imports.push(firstArg.text.replace(/^['"]|['"]$/g, ""));
          }
        }
        break;
      }
    }

    for (const child of node.namedChildren) {
      visit(child);
    }
  }

  visit(tree.rootNode);
  return { functions, classes, imports };
}

function extractPython(sourceCode: string): Extraction {
  const parser = new Parser();
  parser.setLanguage(TreeSitterPython);
  const tree = parser.parse(sourceCode);

  const functions: SymbolOccurrence[] = [];
  const classes: SymbolOccurrence[] = [];
  const imports: string[] = [];

  function visit(node: Parser.SyntaxNode) {
    switch (node.type) {
      case "function_definition": {
        const name = nameOfNode(node.childForFieldName("name"));
        if (name) functions.push({ name, line: lineOf(node) });
        break;
      }
      case "class_definition": {
        const name = nameOfNode(node.childForFieldName("name"));
        if (name) classes.push({ name, line: lineOf(node) });
        break;
      }
      case "import_statement": {
        // "import os" / "import os, sys" / "import os as o" — each module
        // (aliased or not) is a direct named child of the statement.
        for (const child of node.namedChildren) {
          if (child.type === "dotted_name") imports.push(child.text);
          else if (child.type === "aliased_import") {
            const dotted = child.namedChildren.find((c) => c.type === "dotted_name");
            if (dotted) imports.push(dotted.text);
          }
        }
        break;
      }
      case "import_from_statement": {
        const moduleName = nameOfNode(node.childForFieldName("module_name"));
        if (moduleName) imports.push(moduleName);
        break;
      }
    }

    for (const child of node.namedChildren) {
      visit(child);
    }
  }

  visit(tree.rootNode);
  return { functions, classes, imports };
}

function extractGo(sourceCode: string): Extraction {
  const parser = new Parser();
  parser.setLanguage(TreeSitterGo);
  const tree = parser.parse(sourceCode);

  const functions: SymbolOccurrence[] = [];
  const classes: SymbolOccurrence[] = [];
  const imports: string[] = [];

  function visit(node: Parser.SyntaxNode) {
    switch (node.type) {
      case "function_declaration":
      case "method_declaration": {
        const name = nameOfNode(node.childForFieldName("name"));
        if (name) functions.push({ name, line: lineOf(node) });
        break;
      }
      case "type_spec": {
        // Go has no classes — a named struct type is the closest analog.
        const typeNode = node.childForFieldName("type");
        if (typeNode?.type === "struct_type") {
          const name = nameOfNode(node.childForFieldName("name"));
          if (name) classes.push({ name, line: lineOf(node) });
        }
        break;
      }
      case "import_spec": {
        const pathNode = node.childForFieldName("path");
        if (pathNode) imports.push(pathNode.text.replace(/^['"]|['"]$/g, ""));
        break;
      }
    }

    for (const child of node.namedChildren) {
      visit(child);
    }
  }

  visit(tree.rootNode);
  return { functions, classes, imports };
}

function extractRust(sourceCode: string): Extraction {
  const parser = new Parser();
  parser.setLanguage(TreeSitterRust);
  const tree = parser.parse(sourceCode);

  const functions: SymbolOccurrence[] = [];
  const classes: SymbolOccurrence[] = [];
  const imports: string[] = [];

  function visit(node: Parser.SyntaxNode) {
    switch (node.type) {
      case "function_item": {
        // Recursion into impl_item below reaches methods too — Rust
        // represents them as a plain function_item nested inside the impl.
        const name = nameOfNode(node.childForFieldName("name"));
        if (name) functions.push({ name, line: lineOf(node) });
        break;
      }
      case "struct_item":
      case "enum_item": {
        // Rust has no classes — struct/enum are the closest analog.
        const name = nameOfNode(node.childForFieldName("name"));
        if (name) classes.push({ name, line: lineOf(node) });
        break;
      }
      case "use_declaration": {
        const argument = node.childForFieldName("argument");
        if (argument) imports.push(argument.text);
        break;
      }
    }

    for (const child of node.namedChildren) {
      visit(child);
    }
  }

  visit(tree.rootNode);
  return { functions, classes, imports };
}

function extractJava(sourceCode: string): Extraction {
  const parser = new Parser();
  parser.setLanguage(TreeSitterJava);
  const tree = parser.parse(sourceCode);

  const functions: SymbolOccurrence[] = [];
  const classes: SymbolOccurrence[] = [];
  const imports: string[] = [];

  function visit(node: Parser.SyntaxNode) {
    switch (node.type) {
      case "method_declaration":
      case "constructor_declaration": {
        const name = nameOfNode(node.childForFieldName("name"));
        if (name) functions.push({ name, line: lineOf(node) });
        break;
      }
      case "class_declaration":
      case "interface_declaration":
      case "enum_declaration": {
        const name = nameOfNode(node.childForFieldName("name"));
        if (name) classes.push({ name, line: lineOf(node) });
        break;
      }
      case "import_declaration": {
        // First named child is the (possibly scoped) identifier being
        // imported, e.g. "java.util.List" or "java.util" for a wildcard.
        const target = node.namedChildren[0];
        if (target) imports.push(target.text);
        break;
      }
    }

    for (const child of node.namedChildren) {
      visit(child);
    }
  }

  visit(tree.rootNode);
  return { functions, classes, imports };
}

function extractFile(filePath: string, projectPath: string): FileExtraction {
  const sourceCode = fs.readFileSync(filePath, "utf-8");
  const language = detectLanguage(filePath);

  let extraction: Extraction;
  switch (language) {
    case "typescript":
      extraction = extractJsTs(sourceCode, TypeScript);
      break;
    case "tsx":
      extraction = extractJsTs(sourceCode, TSX);
      break;
    case "javascript":
      extraction = extractJsTs(sourceCode, TreeSitterJavaScript);
      break;
    case "python":
      extraction = extractPython(sourceCode);
      break;
    case "go":
      extraction = extractGo(sourceCode);
      break;
    case "rust":
      extraction = extractRust(sourceCode);
      break;
    case "java":
      extraction = extractJava(sourceCode);
      break;
    default:
      throw new Error(`Unsupported file extension: ${filePath}`);
  }

  return {
    relativePath: path.relative(projectPath, filePath),
    ...extraction,
  };
}

export interface AnalyzeCodebaseResult {
  [key: string]: unknown;
  files_indexed: number;
  functions: number;
  classes: number;
  renames: SymbolRename[];
}

export interface SymbolRename {
  file: string;
  kind: "function" | "class";
  oldName: string;
  newName: string;
  line: number;
}

// Rename heuristic (Phase 2, Item 4): within one file, if a symbol at a
// given line disappears and a different symbol of the SAME kind appears
// at that exact line in the new extraction, that's a rename — a plain
// identifier edit doesn't shift surrounding lines. Multiple simultaneous
// renames at different lines in the same file are each detected
// independently; a line whose old/new names both change kind (function
// -> class) isn't treated as a rename, since that's a different symbol
// entirely, not an edit of the old one.
function detectRenames(
  oldSymbols: { name: string; line: number }[],
  newSymbols: { name: string; line: number }[],
  kind: "function" | "class",
  file: string
): SymbolRename[] {
  const newByLine = new Map<number, string[]>();
  for (const sym of newSymbols) {
    if (!newByLine.has(sym.line)) newByLine.set(sym.line, []);
    newByLine.get(sym.line)!.push(sym.name);
  }

  const renames: SymbolRename[] = [];
  for (const old of oldSymbols) {
    const candidates = newByLine.get(old.line);
    if (!candidates) continue;
    const newName = candidates.find((name) => name !== old.name);
    if (newName) {
      renames.push({ file, kind, oldName: old.name, newName, line: old.line });
    }
  }
  return renames;
}

export function analyzeCodebase(projectPath: string): AnalyzeCodebaseResult {
  const resolvedProjectPath = path.resolve(projectPath);
  const db = openDb(resolvedProjectPath);

  const insertFile = db.prepare(
    "INSERT INTO files (file_path, file_name, indexed_at) VALUES (?, ?, ?) ON CONFLICT(file_path) DO UPDATE SET indexed_at = excluded.indexed_at RETURNING id"
  );
  const selectOldFunctions = db.prepare("SELECT name, line FROM functions WHERE file_id = ?");
  const selectOldClasses = db.prepare("SELECT name, line FROM classes WHERE file_id = ?");
  const deleteChildren = db.prepare("DELETE FROM functions WHERE file_id = ?");
  const deleteClasses = db.prepare("DELETE FROM classes WHERE file_id = ?");
  const deleteImports = db.prepare("DELETE FROM imports WHERE file_id = ?");
  const insertFunction = db.prepare("INSERT INTO functions (file_id, name, line) VALUES (?, ?, ?)");
  const insertClass = db.prepare("INSERT INTO classes (file_id, name, line) VALUES (?, ?, ?)");
  const insertImport = db.prepare("INSERT INTO imports (file_id, source) VALUES (?, ?)");

  const files = walkProjectFiles(resolvedProjectPath);
  let filesIndexed = 0;
  let totalFunctions = 0;
  let totalClasses = 0;
  const renames: SymbolRename[] = [];

  const runAll = db.transaction((filePaths: string[]) => {
    for (const filePath of filePaths) {
      let extraction: FileExtraction;
      try {
        extraction = extractFile(filePath, resolvedProjectPath);
      } catch {
        // Tree-sitter (or the file read) choked on this file — better-sqlite3
        // transactions roll back entirely on a throw, so skipping here
        // (rather than letting it propagate) is what keeps one bad file from
        // wiping out every other file already processed in this run.
        continue;
      }

      const row = insertFile.get(
        extraction.relativePath,
        path.basename(extraction.relativePath),
        new Date().toISOString()
      ) as { id: number };
      const fileId = row.id;

      const oldFunctions = selectOldFunctions.all(fileId) as { name: string; line: number }[];
      const oldClasses = selectOldClasses.all(fileId) as { name: string; line: number }[];
      renames.push(
        ...detectRenames(oldFunctions, extraction.functions, "function", extraction.relativePath),
        ...detectRenames(oldClasses, extraction.classes, "class", extraction.relativePath)
      );

      deleteChildren.run(fileId);
      deleteClasses.run(fileId);
      deleteImports.run(fileId);

      for (const fn of extraction.functions) {
        insertFunction.run(fileId, fn.name, fn.line);
        totalFunctions++;
      }
      for (const cls of extraction.classes) {
        insertClass.run(fileId, cls.name, cls.line);
        totalClasses++;
      }
      for (const source of extraction.imports) {
        insertImport.run(fileId, source);
      }

      filesIndexed++;
    }
  });

  runAll(files);
  db.close();

  return {
    files_indexed: filesIndexed,
    functions: totalFunctions,
    classes: totalClasses,
    renames,
  };
}

function findFileRow(
  db: Database.Database,
  fileName: string
): { id: number; file_path: string; file_name: string } | undefined {
  const exact = db
    .prepare("SELECT id, file_path, file_name FROM files WHERE file_path = ?")
    .get(fileName) as { id: number; file_path: string; file_name: string } | undefined;
  if (exact) return exact;

  return db
    .prepare("SELECT id, file_path, file_name FROM files WHERE file_name = ?")
    .get(path.basename(fileName)) as
    | { id: number; file_path: string; file_name: string }
    | undefined;
}

export interface FileSummary {
  [key: string]: unknown;
  file_path: string;
  functions: string[];
  classes: string[];
}

export function getFileSummary(projectPath: string, fileName: string): FileSummary {
  const resolvedProjectPath = path.resolve(projectPath);
  const dbPath = getDbPath(resolvedProjectPath);
  if (!fs.existsSync(dbPath)) {
    throw new Error(
      `No AST index found at ${dbPath}. Run analyze_codebase on this project first.`
    );
  }

  const db = new Database(dbPath, { readonly: true });
  try {
    const fileRow = findFileRow(db, fileName);
    if (!fileRow) {
      throw new Error(`File "${fileName}" not found in the AST index for ${resolvedProjectPath}.`);
    }

    const functions = (
      db.prepare("SELECT name FROM functions WHERE file_id = ?").all(fileRow.id) as {
        name: string;
      }[]
    ).map((r) => r.name);
    const classes = (
      db.prepare("SELECT name FROM classes WHERE file_id = ?").all(fileRow.id) as {
        name: string;
      }[]
    ).map((r) => r.name);

    return { file_path: fileRow.file_path, functions, classes };
  } finally {
    db.close();
  }
}

export interface FileDependencies {
  [key: string]: unknown;
  file_path: string;
  imports: string[];
}

export function findDependencies(projectPath: string, fileName: string): FileDependencies {
  const resolvedProjectPath = path.resolve(projectPath);
  const dbPath = getDbPath(resolvedProjectPath);
  if (!fs.existsSync(dbPath)) {
    throw new Error(
      `No AST index found at ${dbPath}. Run analyze_codebase on this project first.`
    );
  }

  const db = new Database(dbPath, { readonly: true });
  try {
    const fileRow = findFileRow(db, fileName);
    if (!fileRow) {
      throw new Error(`File "${fileName}" not found in the AST index for ${resolvedProjectPath}.`);
    }

    const imports = (
      db.prepare("SELECT source FROM imports WHERE file_id = ?").all(fileRow.id) as {
        source: string;
      }[]
    ).map((r) => r.source);

    return { file_path: fileRow.file_path, imports };
  } finally {
    db.close();
  }
}

export interface SymbolLocation {
  file: string;
  line: number;
}

// Phase 2, Item 4: every function/class name in the index, mapped to
// where it's defined — used to find which symbols a memory's content
// mentions (cmdAnalyze, cli.ts) and which symbols a given file defines
// (cmdWhy's symbol-linked-memories lookup).
export function getSymbolMap(projectPath: string): Record<string, SymbolLocation[]> {
  const resolvedProjectPath = path.resolve(projectPath);
  const dbPath = getDbPath(resolvedProjectPath);
  if (!fs.existsSync(dbPath)) return {};

  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db
      .prepare(
        `SELECT f.name AS name, fi.file_path AS file, f.line AS line FROM functions f
           JOIN files fi ON fi.id = f.file_id
         UNION ALL
         SELECT c.name AS name, fi.file_path AS file, c.line AS line FROM classes c
           JOIN files fi ON fi.id = c.file_id`
      )
      .all() as { name: string; file: string; line: number }[];

    const map: Record<string, SymbolLocation[]> = {};
    for (const row of rows) {
      if (!map[row.name]) map[row.name] = [];
      map[row.name].push({ file: row.file, line: row.line });
    }
    return map;
  } finally {
    db.close();
  }
}

// Every symbol name defined in `fileName`, functions and classes combined
// — used by `cm why` to find memories linked via a symbol defined in that
// file, without needing the caller to know the file's symbols up front.
export function getSymbolNamesInFile(projectPath: string, fileName: string): string[] {
  const resolvedProjectPath = path.resolve(projectPath);
  const dbPath = getDbPath(resolvedProjectPath);
  if (!fs.existsSync(dbPath)) return [];

  const db = new Database(dbPath, { readonly: true });
  try {
    const fileRow = findFileRow(db, fileName);
    if (!fileRow) return [];

    const functionNames = (
      db.prepare("SELECT name FROM functions WHERE file_id = ?").all(fileRow.id) as { name: string }[]
    ).map((r) => r.name);
    const classNames = (
      db.prepare("SELECT name FROM classes WHERE file_id = ?").all(fileRow.id) as { name: string }[]
    ).map((r) => r.name);

    return [...functionNames, ...classNames];
  } finally {
    db.close();
  }
}
