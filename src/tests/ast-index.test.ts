// Unit tests for Phase 2, Item 4 additions to src/ast-index.ts: line
// numbers on indexed symbols, the symbol map, and rename detection
// between two analyzeCodebase runs. Pure filesystem/sqlite — no Supabase,
// no network. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { analyzeCodebase, getSymbolMap, getSymbolNamesInFile, findDependencies } from "../ast-index.js";

function makeTempProject(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "stackmem-astindex-test-"));
}

test("analyzeCodebase records a line number for each function and class", () => {
  const dir = makeTempProject();
  try {
    fs.writeFileSync(
      path.join(dir, "sample.ts"),
      ["export function topLevelFn() {}", "", "export class SampleClass {}", ""].join("\n")
    );
    analyzeCodebase(dir);

    const symbolMap = getSymbolMap(dir);
    assert.ok(symbolMap.topLevelFn, "expected topLevelFn in the symbol map");
    assert.equal(symbolMap.topLevelFn[0].line, 1);
    assert.ok(symbolMap.SampleClass, "expected SampleClass in the symbol map");
    assert.equal(symbolMap.SampleClass[0].line, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("getSymbolNamesInFile returns every function/class name defined in that file", () => {
  const dir = makeTempProject();
  try {
    fs.writeFileSync(
      path.join(dir, "sample.ts"),
      ["export function a() {}", "export function b() {}", "export class C {}", ""].join("\n")
    );
    analyzeCodebase(dir);

    const names = getSymbolNamesInFile(dir, "sample.ts");
    assert.deepEqual(new Set(names), new Set(["a", "b", "C"]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Phase 2, Item 4: a symbol renamed in place (same line, new name) between
// two analyzeCodebase runs on the same project should be reported as a
// rename, not silently dropped-and-added.
test("analyzeCodebase detects a function renamed at the same line between two runs", () => {
  const dir = makeTempProject();
  try {
    const filePath = path.join(dir, "sample.ts");
    fs.writeFileSync(filePath, "export function getUserById(id) { return id; }\n");
    analyzeCodebase(dir);

    fs.writeFileSync(filePath, "export function getUserByUuid(id) { return id; }\n");
    const second = analyzeCodebase(dir);

    assert.equal(second.renames.length, 1);
    assert.equal(second.renames[0].oldName, "getUserById");
    assert.equal(second.renames[0].newName, "getUserByUuid");
    assert.equal(second.renames[0].kind, "function");
    assert.equal(second.renames[0].line, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("analyzeCodebase reports no renames when nothing changed between two runs", () => {
  const dir = makeTempProject();
  try {
    const filePath = path.join(dir, "sample.ts");
    fs.writeFileSync(filePath, "export function stable() {}\n");
    analyzeCodebase(dir);
    const second = analyzeCodebase(dir);

    assert.equal(second.renames.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("analyzeCodebase does not report a rename when a symbol is simply added at a new line", () => {
  const dir = makeTempProject();
  try {
    const filePath = path.join(dir, "sample.ts");
    fs.writeFileSync(filePath, "export function first() {}\n");
    analyzeCodebase(dir);

    fs.writeFileSync(filePath, "export function first() {}\nexport function second() {}\n");
    const second = analyzeCodebase(dir);

    assert.equal(second.renames.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Phase 2, Item 5: Tree-Sitter language expansion — Python, Go, Rust, and
// Java each extract functions, classes (or the closest per-language
// analog), and imports, auto-detected from the file extension.

test("analyzeCodebase extracts Python functions, classes, and imports", () => {
  const dir = makeTempProject();
  try {
    fs.writeFileSync(
      path.join(dir, "sample.py"),
      [
        "import os",
        "from foo.bar import baz",
        "",
        "def top_level_fn(x):",
        "    return x",
        "",
        "class MyClass:",
        "    def method_one(self):",
        "        pass",
        "",
      ].join("\n")
    );
    const result = analyzeCodebase(dir);
    assert.equal(result.files_indexed, 1);

    const names = getSymbolNamesInFile(dir, "sample.py");
    assert.deepEqual(new Set(names), new Set(["top_level_fn", "MyClass", "method_one"]));

    const imports = findDependencies(dir, "sample.py").imports;
    assert.deepEqual(new Set(imports), new Set(["os", "foo.bar"]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("analyzeCodebase extracts Go functions, struct-as-class, and imports", () => {
  const dir = makeTempProject();
  try {
    fs.writeFileSync(
      path.join(dir, "sample.go"),
      [
        "package main",
        "",
        'import "fmt"',
        "",
        "func TopLevelFn(x int) int {",
        "\treturn x",
        "}",
        "",
        "type MyStruct struct {",
        "\tField int",
        "}",
        "",
        "func (m *MyStruct) Method() {}",
        "",
      ].join("\n")
    );
    const result = analyzeCodebase(dir);
    assert.equal(result.files_indexed, 1);

    const symbolMap = getSymbolMap(dir);
    assert.ok(symbolMap.TopLevelFn, "expected TopLevelFn (function)");
    assert.ok(symbolMap.Method, "expected Method (method)");
    assert.ok(symbolMap.MyStruct, "expected MyStruct (struct, as a class)");

    const imports = findDependencies(dir, "sample.go").imports;
    assert.deepEqual(imports, ["fmt"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("analyzeCodebase extracts Rust functions, struct/enum-as-class, and imports", () => {
  const dir = makeTempProject();
  try {
    fs.writeFileSync(
      path.join(dir, "sample.rs"),
      [
        "use std::collections::HashMap;",
        "",
        "fn top_level_fn(x: i32) -> i32 {",
        "    x",
        "}",
        "",
        "struct MyStruct {",
        "    field: i32,",
        "}",
        "",
        "impl MyStruct {",
        "    fn method_one(&self) {}",
        "}",
        "",
        "enum MyEnum { A, B }",
        "",
      ].join("\n")
    );
    const result = analyzeCodebase(dir);
    assert.equal(result.files_indexed, 1);

    const symbolMap = getSymbolMap(dir);
    assert.ok(symbolMap.top_level_fn, "expected top_level_fn");
    assert.ok(symbolMap.method_one, "expected method_one (inside impl)");
    assert.ok(symbolMap.MyStruct, "expected MyStruct (struct, as a class)");
    assert.ok(symbolMap.MyEnum, "expected MyEnum (enum, as a class)");

    const imports = findDependencies(dir, "sample.rs").imports;
    assert.deepEqual(imports, ["std::collections::HashMap"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("analyzeCodebase extracts Java methods, classes/interfaces, and imports", () => {
  const dir = makeTempProject();
  try {
    fs.writeFileSync(
      path.join(dir, "Sample.java"),
      [
        "import java.util.List;",
        "",
        "public class MyClass {",
        "    public int methodOne(int x) {",
        "        return x;",
        "    }",
        "}",
        "",
        "interface MyInterface {}",
        "",
      ].join("\n")
    );
    const result = analyzeCodebase(dir);
    assert.equal(result.files_indexed, 1);

    const symbolMap = getSymbolMap(dir);
    assert.ok(symbolMap.methodOne, "expected methodOne");
    assert.ok(symbolMap.MyClass, "expected MyClass");
    assert.ok(symbolMap.MyInterface, "expected MyInterface (as a class)");

    const imports = findDependencies(dir, "Sample.java").imports;
    assert.deepEqual(imports, ["java.util.List"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("analyzeCodebase skips files with unsupported extensions", () => {
  const dir = makeTempProject();
  try {
    fs.writeFileSync(path.join(dir, "notes.md"), "# just some notes\n");
    const result = analyzeCodebase(dir);
    assert.equal(result.files_indexed, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
