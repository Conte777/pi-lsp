import { afterEach, beforeEach, expect, test } from "vitest";
import { createHarness, type Harness, isAlive } from "./harness";

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

test("concurrent navigation waits for initialization", async () => {
  await h.write("main.ts", "ok");
  await h.globalConfig([h.fixtureServer({ env: { LSP_TRANSCRIPT: h.transcript, LSP_MODE: "slow" } })]);
  const params = { path: "main.ts", line: 0, character: 0 };
  const first = h.call("lsp_hover", params);
  await expect.poll(async () => (await h.wire()).some((entry) => entry.method === "initialize")).toBe(true);
  const results = await Promise.allSettled([first, h.call("lsp_hover", params)]);
  expect(results.map((result) => result.status === "fulfilled" ? "fulfilled" : String(result.reason))).toEqual(["fulfilled", "fulfilled"]);
});

test("shutdown escalates when a subprocess ignores SIGTERM", async () => {
  await h.write("main.ts", "ok");
  await h.globalConfig([h.fixtureServer({ env: { LSP_TRANSCRIPT: h.transcript, LSP_MODE: "stubborn" } })]);
  await h.call("lsp_hover", { path: "main.ts", line: 0, character: 0 });
  const pid = (await h.wire()).find((entry) => entry.started)?.started;
  expect(pid).toBeTypeOf("number");
  try {
    await h.shutdown();
    await expect.poll(() => isAlive(pid as number), { timeout: 2600 }).toBe(false);
  } finally {
    if (pid && isAlive(pid)) process.kill(pid, "SIGKILL");
    await expect.poll(() => isAlive(pid as number)).toBe(false);
  }
});

test("skips redundant didChange when document text is unchanged", async () => {
  await h.write("main.ts", "const x = 1;\n");
  await h.globalConfig([h.fixtureServer()]);
  const params = { path: "main.ts", line: 0, character: 6 };
  const [hover, definition] = await Promise.all([
    h.call("lsp_hover", params),
    h.call("lsp_definition", params),
  ]);
  expect(hover).toContain("fixture hover");
  expect(definition).toBe("No result");
  expect(await h.call("lsp_hover", params)).toContain("fixture hover");

  let wire = await h.wire();
  expect(wire.filter((entry) => entry.method === "textDocument/didOpen")).toHaveLength(1);
  expect(wire.filter((entry) => entry.method === "textDocument/didChange")).toHaveLength(0);

  await h.write("main.ts", "const x = 2;\n");
  expect(await h.call("lsp_hover", params)).toContain("fixture hover");
  wire = await h.wire();
  expect(wire.filter((entry) => entry.method === "textDocument/didChange")).toMatchObject([
    { params: { textDocument: { version: 2 }, contentChanges: [{ text: "const x = 2;\n" }] } },
  ]);
});
