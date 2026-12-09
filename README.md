# pi-lsp

Declarative Pi extension for LSP diagnostics and language-server navigation tools.

## Why

`pi-lsp` lets users configure language servers with JSON and reuse their processes across agent turns.

## Install

```bash
pi install npm:pi-lsp
```

For local development:

```bash
pi install /absolute/path/to/pi-lsp
```

## Configuration

Global config, trusted automatically:

```text
~/.pi/agent/lsp.json
```

Project-local config, requires trust:

```text
.pi/lsp.json
```

Project entries override global entries with the same `id`. A project entry with `"enabled": false` disables the global entry with that `id`.

## Trust and security

Project-local config can auto-run binaries on your machine. For that reason:

- project-local config content is hashed;
- unknown hashes prompt for `Trust once`, `Trust always`, or `Reject`;
- the prompt shows every configured LSP binary;
- `Trust always` stores the hash in `~/.pi/agent/trust/lsp.json`;
- changing the config changes the hash and asks again;
- non-interactive mode rejects project-local config by default;
- servers are spawned as `bin` + `args[]`, never as shell strings.

Global config is considered trusted because it is user-owned agent configuration.

## Example config

```json
{
  "version": 1,
  "servers": [
    {
      "id": "gopls",
      "enabled": true,
      "include": ["**/*.go"],
      "rootMarkers": ["go.mod"],
      "bin": "gopls",
      "args": [],
      "cwd": "{root}",
      "languageIdByExtension": { ".go": "go" },
      "startupTimeoutMs": 45000,
      "diagnosticsWaitMs": 1500,
      "initializationOptions": {},
      "settings": {}
    },
    {
      "id": "pyright",
      "enabled": true,
      "include": ["**/*.py", "**/*.pyi"],
      "rootMarkers": ["pyproject.toml", "setup.py", "requirements.txt"],
      "bin": "pyright-langserver",
      "args": ["--stdio"],
      "cwd": "{root}",
      "languageIdByExtension": { ".py": "python", ".pyi": "python" },
      "startupTimeoutMs": 45000,
      "diagnosticsWaitMs": 2000,
      "initializationOptions": {},
      "settings": {}
    },
    {
      "id": "clangd",
      "enabled": true,
      "include": ["**/*.c", "**/*.h", "**/*.cpp", "**/*.hpp", "**/*.cc", "**/*.cxx"],
      "rootMarkers": ["compile_commands.json", ".clangd"],
      "bin": "clangd",
      "args": ["--background-index"],
      "cwd": "{root}",
      "languageIdByExtension": {
        ".c": "c",
        ".h": "c",
        ".cpp": "cpp",
        ".hpp": "cpp",
        ".cc": "cpp",
        ".cxx": "cpp"
      },
      "startupTimeoutMs": 45000,
      "diagnosticsWaitMs": 2000,
      "initializationOptions": {},
      "settings": {}
    }
  ]
}
```

## Behavior

After a successful `write` or `edit`:

1. finds servers matching `include` / `exclude`;
2. finds `{root}` using `rootMarkers`;
3. starts or reuses one LSP process per `(server id, root)`;
4. reads the current file content;
5. sends `textDocument/didOpen` or `textDocument/didChange`;
6. sends `textDocument/didSave` when the server supports save;
7. if the server advertises LSP 3.17 pull diagnostics (`diagnosticProvider`, e.g. `ty server`, `ruff server`), requests `textDocument/diagnostic` directly (retrying once on `ServerCancelled` with `retriggerRequest`); otherwise waits `diagnosticsWaitMs` for `textDocument/publishDiagnostics`;
8. appends the latest diagnostics to the original tool result.

Diagnostics do **not** make `write` / `edit` fail. They are extra context for the model. Summaries that contain issues are also sent as a user-visible, tool-styled diagnostic notice.

### Diagnostic modes (`diagnosticsMode`)

By default (`"diagnosticsMode": "all"`), every `write`/`edit` appends the full current diagnostic list (or `✅ <server>: no diagnostics`).

Set `"diagnosticsMode": "delta"` either at the top level of `lsp.json` (as a default for all servers in that file) or on individual server entries to reduce context noise:

- clean files with no changes stay silent (nothing appended to the tool result);
- unchanged diagnostics stay silent even when line numbers shift;
- only newly introduced diagnostics are reported on subsequent edits;
- when previously reported diagnostics are fixed, a one-line resolution summary is appended;
- `lsp_diagnostics({ path })` always returns the full current diagnostic list.

On `session_shutdown`, the extension sends `shutdown`, then `exit`, then kills the process as fallback.

## LLM tools

`pi-lsp` registers tools for the model, not slash commands:

- `lsp_diagnostics({ path })`
- `lsp_hover({ path, line, character })`
- `lsp_definition({ path, line, character })`
- `lsp_references({ path, line, character, includeDeclaration })`
- `lsp_symbols({ path })`

## Relative paths and placeholders

Path resolution:

1. absolute paths are used as-is;
2. relative `bin`, `config`, and `cwd` values with `/` are resolved relative to `{root}`;
3. bare binary names are resolved through `PATH`.

Placeholders:

- `{workspace}` — Pi working directory or directory containing project `.pi` config
- `{root}` — nearest directory containing one of `rootMarkers`
- `{file}` — absolute file path
- `{relFile}` — file path relative to `{root}`
- `{dir}` — absolute file directory
- `{relDir}` — file directory relative to `{root}`
- `{config}` — resolved server config path
- `{configDir}` — directory containing `{config}`

## Output example

```text
LSP diagnostics:

✅ gopls: no diagnostics
```

```text
LSP diagnostics:

⚠️ pyright:
src/app.py:12:8 - error: Argument of type "str" cannot be assigned to parameter "int"
```

## Disable a server

```json
{
  "version": 1,
  "servers": [{ "id": "gopls", "enabled": false }]
}
```

## Development

`npm install` installs a pre-commit hook that runs lint, type checking, and tests through `npm run verify`. The hook checks files without rewriting or staging them.

```bash
npm install
npm run verify
npm pack --dry-run
```

## Releases

CI runs lint, type checking, and tests with a real language server on pushes and pull requests to `main`.

To release, update the version in `package.json` and `package-lock.json`, commit it to `main`, and push a matching tag such as `v0.1.8`. The release workflow rejects tags whose commit is outside `main` or whose version differs from `package.json`. After verification, it publishes the package to npm and attaches the same archive to a GitHub Release.

npm trusted publishing must authorize repository `Conte777/pi-lsp`, workflow `release.yml`, with permission to publish directly. No npm token secret is required.
