import { describe, expect, it } from "vitest";
import { buildSpawnSpec } from "../extensions/_shared/spawn";

describe("buildSpawnSpec", () => {
  it("passes a POSIX command through unchanged", () => {
    const spec = buildSpawnSpec("/usr/local/bin/basedpyright-langserver", ["--stdio"], "linux", undefined);
    expect(spec.file).toBe("/usr/local/bin/basedpyright-langserver");
    expect(spec.args).toEqual(["--stdio"]);
    expect(spec.windowsVerbatimArguments).toBe(false);
  });

  it("runs a Windows .cmd shim through ComSpec with a verbatim command line", () => {
    const bin = "C:\\Program Files\\nodejs\\typescript-language-server.cmd";
    const spec = buildSpawnSpec(bin, ["--stdio"], "win32", "C:\\Windows\\System32\\cmd.exe");
    expect(spec.file).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(spec.args).toEqual(["/d", "/s", "/c", `""${bin}" --stdio"`]);
    expect(spec.windowsVerbatimArguments).toBe(true);
  });

  it("quotes Windows arguments that carry spaces", () => {
    const spec = buildSpawnSpec("C:\\tools\\server.cmd", ["C:\\work dir\\lib", "--stdio"], "win32", "cmd.exe");
    expect(spec.args[3]).toBe(`""C:\\tools\\server.cmd" "C:\\work dir\\lib" --stdio"`);
  });

  it("spawns a Windows .exe directly", () => {
    const spec = buildSpawnSpec("C:\\tools\\gopls.exe", [], "win32", "cmd.exe");
    expect(spec.file).toBe("C:\\tools\\gopls.exe");
    expect(spec.args).toEqual([]);
    expect(spec.windowsVerbatimArguments).toBe(false);
  });
});