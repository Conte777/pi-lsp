import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createHarness, type Harness, isAlive } from "./harness";

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });
const text = (result: Awaited<ReturnType<Harness["event"]>>) => result?.content?.filter((item) => item.type === "text").map((item) => item.text).join("\n") ?? "";

test("rejects untrusted project commands without spawning", async () => {
  await h.write("main.ts", "BROKEN");
  await h.projectConfig([h.fixtureServer()]);
  expect(text(await h.event("main.ts"))).toContain("project-local config rejected in non-interactive mode");
  expect(await h.call("lsp_hover", { path: "main.ts", line: 0, character: 0 })).toContain("No matching LSP server");
  expect(await h.wire()).toEqual([]);
  await expect(fs.stat(path.join(h.agentDir, "trust/lsp.json"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("persists explicit trust and invalidates it when config bytes change", async () => {
  await h.write("main.ts", "BROKEN");
  await h.globalConfig([{ id: "fixture", bin: path.join(h.base, "must-be-overridden") }]);
  const config = await h.projectConfig([h.fixtureServer()]);
  const prompts: string[] = [];
  h.runner.setUIContext({ ...h.runner.getUIContext(), select: async (title) => { prompts.push(title); return "Trust always"; } }, "tui");
  expect(text(await h.event("main.ts"))).toContain("Invalid fixture document");
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(config);
  expect(prompts[0]).toContain(process.execPath);
  const stored = JSON.parse(await fs.readFile(path.join(h.agentDir, "trust/lsp.json"), "utf8"));
  expect(stored.trustedHashes).toHaveLength(1);
  await h.reload();
  expect(text(await h.event("main.ts"))).toContain("Invalid fixture document");
  await fs.appendFile(config, "\n");
  expect(text(await h.event("main.ts"))).toContain("rejected in non-interactive mode");
  expect((await h.wire()).filter((entry) => entry.method === "textDocument/didOpen")).toHaveLength(2);
});

test("trusts once without persisting and honors project disable overrides", async () => {
  await h.write("main.ts", "BROKEN");
  await h.globalConfig([h.fixtureServer()]);
  await h.projectConfig([{ id: "fixture", enabled: false }]);
  h.runner.setUIContext({ ...h.runner.getUIContext(), select: async () => "Trust once" }, "tui");
  expect(await h.event("main.ts")).toBeUndefined();
  expect(await h.wire()).toEqual([]);
  await expect(fs.stat(path.join(h.agentDir, "trust/lsp.json"))).rejects.toMatchObject({ code: "ENOENT" });
  await h.reload();
  const output = text(await h.event("main.ts"));
  expect(output).toContain("rejected in non-interactive mode");
  expect(output).toContain("Invalid fixture document");
  expect((await h.wire()).filter((entry) => entry.started)).toHaveLength(1);
});

test("reports malformed config while retaining valid global servers", async () => {
  await h.write("main.ts", "BROKEN");
  await h.globalConfig([h.fixtureServer()]);
  await h.write(".pi/lsp.json", "{ invalid JSON");
  const output = text(await h.event("main.ts"));
  expect(output).toContain("Failed to load project lsp config");
  expect(output).toContain("Invalid fixture document");
});

test("matches roots and paths without starting irrelevant servers", async () => {
  await h.write("project/root.marker", "");
  await h.write("project/src/main.ts", "ok");
  await h.write("project/src/skip.ts", "ok");
  await h.write("project/src/main.txt", "ok");
  await h.write("outside.ts", "ok");
  await h.globalConfig([h.fixtureServer({ include: ["**/*.ts"], exclude: ["**/skip.ts"], rootMarkers: ["root.marker"], maxFileSizeBytes: 3 })]);
  expect(await h.event("project/src/skip.ts")).toBeUndefined();
  expect(await h.event("project/src/main.txt")).toBeUndefined();
  expect(text(await h.event("outside.ts"))).toContain("root markers not found");
  await h.write("project/src/large.ts", "too large");
  expect(text(await h.event("project/src/large.ts"))).toContain("file exceeds maxFileSizeBytes (3)");
  expect(await h.wire()).toEqual([]);
  expect(text(await h.event("project/src/main.ts"))).toContain("no diagnostics");
  const root = path.join(h.cwd, "project");
  const wire = await h.wire();
  expect(wire.find((entry) => entry.started)).toMatchObject({ cwd: root, rootEnv: root });
  expect(wire.find((entry) => entry.method === "initialize")).toMatchObject({ params: { rootUri: pathToFileURL(root).href } });
  await h.write("second/root.marker", "");
  await h.write("second/other.ts", "ok");
  expect(text(await h.event("second/other.ts"))).toContain("no diagnostics");
  expect((await h.wire()).filter((entry) => entry.started)).toHaveLength(2);
  await h.globalConfig([h.fixtureServer()]);
  await fs.writeFile(path.join(h.base, "outside.ts"), "ok");
  expect(await h.call("lsp_hover", { path: "../outside.ts", line: 0, character: 0 })).toContain("No matching LSP server");
  expect((await h.wire()).filter((entry) => entry.started)).toHaveLength(2);
});

test("delivers edit diagnostics and clears them after correction", async () => {
  await h.globalConfig([h.fixtureServer({ languageIdByExtension: { ".ts": "typescript" } })]);
  await h.write("main.ts", "BROKEN λ");
  const output = text(await h.event("main.ts"));
  expect(output).toContain("original tool result");
  expect(output).toContain("main.ts:1:3 - error: wire-fixture: Invalid fixture document [17]");
  expect(h.sessionEntries()).toMatchObject([{
    type: "custom",
    customType: "pi-lsp-diagnostics",
    data: { toolCallId: "write-call", summary: expect.stringContaining("Invalid fixture document") },
  }]);
  expect(await h.call("lsp_diagnostics", { path: "main.ts" })).toContain("Invalid fixture document");
  await h.write("main.ts", "fixed λ");
  expect(text(await h.event("main.ts", "edit"))).toContain("no diagnostics");
  expect(await h.call("lsp_diagnostics", { path: "main.ts" })).toContain("no diagnostics recorded");
  expect(h.sessionEntries()).toHaveLength(1);
  const wire = await h.wire();
  expect(wire.filter((entry) => entry.started)).toHaveLength(1);
  expect(wire.filter((entry) => entry.method === "textDocument/didOpen")).toMatchObject([{ params: { textDocument: { languageId: "typescript", version: 1, text: "BROKEN λ" } } }]);
  expect(wire.filter((entry) => entry.method === "textDocument/didChange")).toMatchObject([{ params: { textDocument: { version: 2 }, contentChanges: [{ text: "fixed λ" }] } }]);
  await expect.poll(async () => (await h.wire()).filter((entry) => entry.method === "textDocument/didSave").length).toBe(2);
  const pid = wire.find((entry) => entry.started)?.started;
  expect(pid).toBeTypeOf("number");
  await h.shutdown();
  await expect.poll(() => isAlive(pid as number)).toBe(false);
});

test("forwards navigation and server workspace requests over JSON-RPC", async () => {
  const file = await h.write("src/λ #.ts", "const face = '😀';\nface;");
  await h.globalConfig([h.fixtureServer({ settings: { fixture: true }, initializationOptions: { token: "test" } })]);
  const params = { path: "src/λ #.ts", line: 1, character: 3 };
  expect(JSON.parse(await h.call("lsp_hover", params))).toMatchObject({ contents: { value: "**fixture hover λ**" } });
  expect(await h.call("lsp_definition", params)).toBe("No result");
  expect(JSON.parse(await h.call("lsp_references", params))).toEqual([]);
  await h.call("lsp_references", { ...params, includeDeclaration: true });
  expect(JSON.parse(await h.call("lsp_symbols", { path: params.path }))).toEqual([]);
  const wire = await h.wire();
  expect(wire.find((entry) => entry.method === "textDocument/hover")).toMatchObject({ params: { textDocument: { uri: pathToFileURL(file).href }, position: { line: 1, character: 3 } } });
  expect(wire.find((entry) => entry.method === "textDocument/definition")).toMatchObject({ params: { position: { line: 1, character: 3 } } });
  expect(wire.filter((entry) => entry.method === "textDocument/references")).toMatchObject([{ params: { context: { includeDeclaration: false } } }, { params: { context: { includeDeclaration: true } } }]);
  expect(wire.find((entry) => entry.method === "initialize")).toMatchObject({ params: { initializationOptions: { token: "test" } } });
  expect(wire.find((entry) => entry.method === "workspace/didChangeConfiguration")).toMatchObject({ params: { settings: { fixture: true } } });
  expect(wire.find((entry) => entry.id === "settings" && "result" in entry)).toMatchObject({ result: [{ fixture: true }, { fixture: true }] });
  expect(wire.find((entry) => entry.id === "folders" && "result" in entry)).toMatchObject({ result: [{ uri: pathToFileURL(h.cwd).href }] });
});

test("ignores failed writes and unrelated tools and cancels before starting", async () => {
  await h.globalConfig([h.fixtureServer()]);
  await h.write("main.ts", "ok");
  expect(await h.event("main.ts", "write", true)).toBeUndefined();
  expect(await h.event("main.ts", "read")).toBeUndefined();
  expect(await h.event("")).toBeUndefined();
  expect(await h.call("lsp_hover", { path: "main.ts", line: 0, character: 0 }, AbortSignal.abort())).toBe("Cancelled");
  expect(await h.wire()).toEqual([]);
  expect(text(await h.event("main.ts"))).toContain("no diagnostics");
});

test("reports missing binaries and backs off repeated startup failures", async () => {
  await h.globalConfig([h.fixtureServer({ bin: path.join(h.base, "missing-binary") })]);
  await h.write("main.ts", "ok");
  expect(text(await h.event("main.ts"))).toContain("LSP binary not found");
  const retry = text(await h.event("main.ts"));
  expect(retry).toContain("retry after");
  expect(retry).toContain("original tool result");
  expect(await h.wire()).toEqual([]);
  await h.globalConfig([h.fixtureServer()]);
  await expect.poll(async () => text(await h.event("main.ts")), { timeout: 6000, interval: 250 }).toContain("no diagnostics");
  expect((await h.wire()).filter((entry) => entry.started)).toHaveLength(1);
});

test("retires timed-out processes and retries initialization after backoff", async () => {
  await h.globalConfig([h.fixtureServer({ startupTimeoutMs: 150, env: { LSP_TRANSCRIPT: h.transcript, LSP_MODE: "hang-once" } })]);
  await h.write("main.ts", "ok");
  const started = Date.now();
  expect(text(await h.event("main.ts"))).toContain("initialize timed out after 150ms");
  expect(Date.now() - started).toBeLessThan(3000);
  const firstPid = (await h.wire()).find((entry) => entry.started)?.started;
  expect(firstPid).toBeTypeOf("number");
  expect(text(await h.event("main.ts"))).toContain("retry after");
  await expect.poll(async () => text(await h.event("main.ts")), { timeout: 6000, interval: 250 }).toContain("no diagnostics");
  expect((await h.wire()).filter((entry) => entry.started)).toHaveLength(2);
  await expect.poll(() => isAlive(firstPid as number)).toBe(false);
});

test("propagates request errors and restarts crashed subprocesses", async () => {
  await h.write("main.ts", "ok");
  await h.globalConfig([h.fixtureServer({ env: { LSP_TRANSCRIPT: h.transcript, LSP_MODE: "error" } })]);
  await expect(h.call("lsp_hover", { path: "main.ts", line: 0, character: 0 })).rejects.toThrow("fixture request failed");
  await h.shutdown();
  await expect.poll(async () => (await h.wire()).filter((entry) => entry.started && isAlive(entry.started)).length).toBe(0);
  await h.globalConfig([h.fixtureServer({ id: "crasher", env: { LSP_TRANSCRIPT: h.transcript, LSP_MODE: "crash" } })]);
  await expect(h.call("lsp_hover", { path: "main.ts", line: 0, character: 0 })).rejects.toThrow();
  await expect.poll(async () => (await h.wire()).filter((entry) => entry.started && isAlive(entry.started)).length).toBe(0);
  expect(text(await h.event("main.ts"))).toContain("no diagnostics");
  expect((await h.wire()).filter((entry) => entry.started)).toHaveLength(3);
});

test("validates navigation files before starting a server", async () => {
  await h.globalConfig([h.fixtureServer({ maxFileSizeBytes: 3 })]);
  const params = { path: "main.ts", line: 0, character: 0 };
  await expect(h.call("lsp_hover", params)).rejects.toThrow("ENOENT");
  await h.write("main.ts", "too large");
  await expect(h.call("lsp_hover", params)).rejects.toThrow("file exceeds maxFileSizeBytes (3)");
  expect(await h.wire()).toEqual([]);
  await h.write("main.ts", "ok");
  expect(await h.call("lsp_hover", params)).toContain("fixture hover");
  expect((await h.wire()).filter((entry) => entry.started)).toHaveLength(1);
});

test("pulls diagnostics over textDocument/diagnostic without waiting for diagnosticsWaitMs", async () => {
  await h.globalConfig([h.fixtureServer({
    diagnosticsWaitMs: 10_000,
    env: { LSP_TRANSCRIPT: h.transcript, LSP_MODE: "pull-retrigger" },
  })]);
  await h.write("main.ts", "BROKEN");
  const started = Date.now();
  const first = text(await h.event("main.ts"));
  expect(Date.now() - started).toBeLessThan(3_000);
  expect(first).toContain("main.ts:1:3 - error: wire-fixture: Invalid fixture document [17]");
  expect(await h.call("lsp_diagnostics", { path: "main.ts" })).toContain("Invalid fixture document");

  // Unchanged report keeps cached diagnostics and passes previousResultId.
  await h.write("main.ts", "BROKEN // comment");
  const second = text(await h.event("main.ts", "edit"));
  expect(second).toContain("Invalid fixture document");

  // Fixing clears pulled diagnostics.
  await h.write("main.ts", "fixed");
  const third = text(await h.event("main.ts", "edit"));
  expect(third).toContain("no diagnostics");
  expect(await h.call("lsp_diagnostics", { path: "main.ts" })).toContain("no diagnostics recorded");

  const pulls = (await h.wire()).filter((entry) => entry.method === "textDocument/diagnostic");
  expect(pulls).toHaveLength(4); // initial ServerCancelled + retry + unchanged + fixed
  expect(pulls[0]).toMatchObject({ params: { identifier: "wire-pull" } });
  expect(pulls[2]).toMatchObject({ params: { identifier: "wire-pull", previousResultId: "pull-17" } });
});

test("reports only diagnostic deltas and stays quiet on clean edits in delta mode", async () => {
  await fs.writeFile(
    path.join(h.agentDir, "lsp.json"),
    JSON.stringify({ diagnosticsMode: "delta", servers: [h.fixtureServer()] }),
  );
  // Clean initial edit stays silent.
  await h.write("main.ts", "ok");
  expect(await h.event("main.ts")).toBeUndefined();
  expect(h.sessionEntries()).toHaveLength(0);

  // Introducing a diagnostic reports it as new and records a UI card.
  await h.write("main.ts", "BROKEN");
  const introduced = text(await h.event("main.ts", "edit"));
  expect(introduced).toContain("fixture (1 new):");
  expect(introduced).toContain("Invalid fixture document");
  expect(h.sessionEntries()).toHaveLength(1);

  // Shifting the same diagnostic down a line stays silent.
  await h.write("main.ts", "\n\nBROKEN");
  expect(await h.event("main.ts", "edit")).toBeUndefined();

  // Adding a second diagnostic reports only the newly introduced one.
  await h.write("main.ts", "\n\nBROKEN\nSECOND");
  const added = text(await h.event("main.ts", "edit"));
  expect(added).toContain("fixture (1 new):");
  expect(added).toContain("Second fixture diagnostic");
  expect(added).not.toContain("Invalid fixture document");

  // Resolving one diagnostic reports resolution while lsp_diagnostics still returns full state.
  await h.write("main.ts", "\n\nBROKEN");
  const partial = text(await h.event("main.ts", "edit"));
  expect(partial).toContain("1 previously reported diagnostic resolved (1 still outstanding)");
  expect(await h.call("lsp_diagnostics", { path: "main.ts" })).toContain("Invalid fixture document");

  // Resolving the final diagnostic reports file clean; subsequent clean edits stay silent.
  await h.write("main.ts", "fixed");
  const cleaned = text(await h.event("main.ts", "edit"));
  expect(cleaned).toContain("1 previously reported diagnostic resolved — file clean");
  await h.write("main.ts", "fixed again");
  expect(await h.event("main.ts", "edit")).toBeUndefined();
});
