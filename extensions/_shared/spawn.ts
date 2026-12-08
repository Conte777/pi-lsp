export interface SpawnSpec {
  file: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

const SHIM_PATTERN = /\.(cmd|bat)$/i;
const CMD_META = /[\s"&|<>^]/;

function quoteForCmd(value: string): string {
  return CMD_META.test(value) ? `"${value}"` : value;
}

/**
 * Windows cannot spawn a `.cmd`/`.bat` shim without a shell (Node raises ENOENT).
 * Route those through ComSpec and pass the whole command line verbatim, so shell
 * quoting is done here instead of by Node's argument encoder.
 */
export function buildSpawnSpec(
  bin: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  comspec: string | undefined = process.env.ComSpec,
): SpawnSpec {
  if (platform !== "win32" || !SHIM_PATTERN.test(bin)) {
    return { file: bin, args: [...args], windowsVerbatimArguments: false };
  }
  const commandLine = [`"${bin}"`, ...args.map(quoteForCmd)].join(" ");
  return {
    file: comspec || "cmd.exe",
    args: ["/d", "/s", "/c", `"${commandLine}"`],
    windowsVerbatimArguments: true,
  };
}