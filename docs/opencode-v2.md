# OpenCode runtime

ThreadSite runs OpenCode 2.6.7 with the pinned `@opencode/client` 2.6.7. The bot adapter is `bot/src/opencode-v2.ts`; the service policy is `opencode/opencode.json`.

The adapter implements session ownership, native inbox submission, persisted execution outcomes, live and saved usage, finish-up steering, provider failover, titles, compaction, conversation revert, stop/reset and project deletion. Persisted messages and live billing overlap and are reconciled rather than added.

The service uses HTTP Basic authentication with username `opencode`. `OPENCODE_SERVER_PASSWORD` is supplied to the bot and mapped to the server's `OPENCODE_PASSWORD`. The service passes the generated policy to OpenCode via `OPENCODE_CONFIG` so config-directory overrides still load it. Docker health requires both the v2 API and an active ThreadSite server plugin. Each project turn also checks its own workspace before submitting work.

The local plugin directory includes `v2/server.mjs`, the entry file OpenCode discovers for local directories. Package exports alone do not enable local discovery. With `OPENCODE_V2_BINARY` pointing to the pinned CLI executable, `npm test` in `opencode/` also checks native plugin activation from both an absolute directory path and a file URL, using isolated temporary state and no provider calls.

Agent state is stored in `/opencode-data/v2`. Workspaces, repositories, static publications and the bot's usage ledger retain their configured locations.

## V2 runtime and commands

`opencode/v2/config.mjs` applies deployment settings to the native policy, including the independent general/explore models, step limit, project brief, MCP timeouts and compaction limits. `opencode/provider-config.mjs` loads host provider overrides and optional compatible catalogs. The Surplus public model fetcher remains enabled by `opencode/providers.json`; its credentials, endpoint, fallback models and context cap are configured through host JSON. See [host provider setup and pricing](deployment.md#opencode-providers-and-credentials). `snapshots` are disabled: the harness owns Git and rollback. The native plugin supplies the six guarded tools (`asset_download`, `asset_import`, `asset_save`, `asset_preview`, `js_syntax_check`, `project_notes`) and `todoread`; v2's experimental `todowrite` is explicitly enabled. Unknown built-in tools, including worktree and terminal management, are removed. Shell commands run in the foreground. OpenCode runs general, explore, `browser-qa` and `asset-forge` asynchronously. ThreadSite tracks each running child session until its report is handled.

The shell policy permits `rg`, scoped `find` and `rm` for explicit editable paths inside `site/` or `scratch/`. The plugin rejects destructive find actions, traversal, rm shell operators/globs, symlinks, and removal of harness inputs such as `site/net/` or generated `site/js/`. The harness enforces dependency seeding, Git ownership, build validation, publication exclusions, symlink checks and static-site limits. These command permissions are application policy, not an operating-system sandbox.

Browser tools are absent for text-only or unknown models, checked both through session permissions and at each native model request. General/explore agents always have browser access disabled. The `asset-forge` agent earns browser tools when its own model accepts images, so a vision fallback can inspect assets even under a text-only builder. Harness browser QA is independent and remains advisory.

Unattended turns use Playwright MCP in the preview container. Chromium runs on the internal preview network with an isolated context per client and a local origin allowlist. The [OpenCode Desktop browser plugin](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin-browser/README.md) depends on an attached desktop for tab control. Its network tunnel gives pages the OpenCode server's network reach. Keep Desktop profiling and Lighthouse experiments in a separate development environment with disposable projects.

Set `OPENCODE_BROWSER_QA_MODEL=provider/model-id` to enable a dedicated `browser-qa`
subagent. Blank disables it. The selected model must advertise image input and
cannot be overridden by the builder's tool call. This agent receives only browser
tools, including when its parent is text-only; it cannot edit files, delegate or
ask the user questions. Generated `AGENTS.md` instructs builders to delegate
bounded UI/gameplay inspections with the URL, viewports, controls and expected
behavior, then review the findings. Networking changes also require an offline
solo check and the project's [two-client relay probe](architecture.md#profiling-gameplay-and-multiplayer).
The builder runs these checks directly when the specialist is unavailable and
it has browser access. Otherwise it reports the coverage gap. QA failures remain
advisory; static validation still applies.

The builder can continue independent work while QA
inspects. Native results return automatically. The bot holds the original turn
open until QA finishes and the parent handles its report, so publication and
billing include the result. Recovery leaves a parked result in the inbox and sends a separate
wake request keyed by its message ID. Stop interrupts the child and drains its notification before the final
parent interrupt, preventing a late result from restarting the stopped turn.
The same ownership, recovery and draining apply to `general`, `explore`
and `asset-forge` children.

## Asset creation (`asset-forge`)

The `asset-forge` subagent is the project's asset specialist for both 2D and
3D. Builders delegate a concrete asset brief — paths under `site/assets/`,
subject, style, palette, sizes and formats — and it delivers the files: it
searches the web and downloads existing reusable media (`websearch` +
`asset_download`, with provenance/license notes), or creates originals in code
(SVG, rasters and PCM WAV via `node` scripts, glTF/GLB for 3D models), keeping
generator scripts in `scratch/`. New originals enter `site/assets` only through
the guarded `asset_save` tool, which enforces destination and size limits,
records `origin: generated` provenance in `ASSET_SOURCES.json`, and rejects
identical bytes already installed under a different name (re-saving the same
file unchanged is an idempotent no-op) so regeneration loops cannot smuggle in
duplicates.

The opencode image ships a media toolchain the agent drives from its scoped
shell: `ffmpeg`/`ffprobe` transcode synthesized PCM into compact `.ogg`/`.mp3`
(a minute of stereo PCM is ~10 MB raw) and convert or resize rasters;
`gltfpack` compresses heavy glTF models under the size cap (`-cc`, producing
`EXT_meshopt_compression` that loads through the seeded `MeshoptDecoder`); and a bundled `svg2png`
command rasterizes SVG sprites at explicit sizes through resvg — the image
carries only DejaVu fonts, so pixel-exact text is authored as paths. When a
tool is absent, guidance falls back to the code-generated original format and
the report says so. Compressed audio previews as a container check via
`asset_preview`, with `ffprobe` for codec and duration detail.

`asset_preview` gives the agent eyes on its own work: images return as
rendered vision input, SVG/glTF/GLB return their structure (GLB via its
embedded JSON) and WAV returns duration/channels/sample-rate, so every asset
is reviewed against the brief before it counts as finished. The tool requires
an image-advertising model and is also offered to the sitebuilder for
reviewing delivered assets.

The agent is told to study what the project already has — listing
`site/assets`, reading `ASSET_SOURCES.json` and the forge-maintained
`site/assets/STYLE.md` (palette, sprite sizes, facing conventions, formats,
atlas policy, updated whenever a convention changes), previewing existing
images and checking how `site/src` loads them — so new assets match the
established style, palette, scale and quality bar instead of arriving as
strangers. Sprite families beyond ~8 small frames are packed into one atlas
with a `frames.json` rectangle map, and Draco models get the pinned decoder
files downloaded once into `site/assets/draco/` (the preview blocks external
origins, so a CDN decoder path fails QA). Its
step budget is 100, and its instructions require batched work — one
parameterized generator script per asset family, consolidated save/preview
passes — so a full brief finishes well inside that budget. With
browser tools it opens the harness asset viewer at
`<preview>/<guild-id>/<thread-id>/__assets/` to see the whole set together,
and the game itself to see its assets in play; its report states what was
verified visually and in-game.

Its permissions stay broader than its edits: it may edit text assets under
`site/assets/**` and everything under `scratch/`, run scoped shell commands
(including the image's media tools `ffmpeg`/`ffprobe`/`gltfpack`/`svg2png`,
and `rm`, still constrained by the command-policy hook to explicit
`site/`/`scratch/` paths), use `websearch`/`webfetch` for sourcing, and
adopt user uploads with `asset_import`. Game source, documents, questions,
delegation and `.env` files remain out of reach, and the native context hook
strips every other tool from its requests. Binaries still enter
`site/assets` only through the guarded tools.

The viewer itself is harness-owned: the preview image bundles it once with
three.js and the glTF loader (Draco and meshopt decoders included;
KTX2-compressed textures are not), then prunes `three` back out of the
runtime image. It serves `<project>/__assets/` (page), a generated
`manifest.json` capped at 1,000 files, and the shared `/__viewer/*` bundle —
never workspace files. It reflects the workspace live and is never published.

Model selection defaults to the turn's selected model — including its variant —
so delegation follows whatever the thread selected. `OPENCODE_ASSET_MODEL`
pins a specific `provider/model-id` instead, and when the pinned or selected
model is unavailable or text-only, delegation falls back to the first healthy
`OPENCODE_ASSET_FALLBACK_MODELS` entry (comma-separated). Every candidate must
be enabled and advertise image input; with none, the delegation fails with
guidance and the builder creates the assets itself. The parent cannot override
the resolved model through the tool call. `OPENCODE_ASSET_MODEL=off` (or
`disable`/`false`/`none`) removes the agent. Malformed model references fail
service startup. Recreate the `opencode` service after changing any of these.

The agent edits only `site/assets/**` text and `scratch/` plus the guarded
asset tools; its permissions deny project source, documents, questions and
delegation, and the native context hook strips every other tool from its
requests. Its quota retries interrupt the child — the failure report reaches
the parent, which adapts — and never block or switch the builder's provider.

Set `OPENCODE_SUBAGENT_MODEL=provider/model-id` in `.env` to select the model for
both `general` and `explore` subagents independently of the builder.
An unset or blank value uses the parent session's selected model and variant.
The selected provider must be available and have any required credentials.
Malformed model references fail service startup.

### Language servers and documentation

Native v2 accepts `lsp` configuration but does not run servers itself. ThreadSite
restores the `lsp` navigation tool and diagnostics after edits using the MIT-licensed
[LSP bridge](https://github.com/christensenjairus/opencode-v2-lsp-support), vendored
at commit `e055c985c4aeef9a557093832bf2c36fbe99a549`. It is composed into the native
ThreadSite plugin; no runtime download or separate plugin installation is needed.
TypeScript, HTML, CSS and JSON servers are already installed in the image and start
lazily per project. Only harness-supplied settings select commands; generated
project configuration is never consulted by the bridge. Navigation rejects paths
and symlinks outside the current project, and servers shut down when the plugin
unloads. The native TypeScript server uses inferred projects without a
`tsconfig.json`. It runs with an empty executable search path to prevent npm
downloads for automatic type acquisition. LSP diagnostics are advisory. The
mandatory compiler, build, and static checks determine whether a site can publish.

[Context7](https://github.com/upstash/context7) is enabled for v2 as a remote,
read-only documentation MCP at `https://mcp.context7.com/mcp`. Only its
`resolve-library-id` and `query-docs` tools are admitted, including for text models
and general/explore subagents. Browser permissions are independent. Indexed docs
may not cover an installed version, so project instructions prioritize installed
declarations and compiler results. Queries should contain public API questions,
never private source, credentials or user conversation text.

No Context7 key is required; optionally set `CONTEXT7_API_KEY` for higher limits.
The key is passed as a bearer header, kept out of checked-in config and tool
results. Set `CONTEXT7_ENABLED=0` to disable the connection. Recreate `opencode`
after either setting changes. Connection, rate-limit or documentation failures
must not block work; agents can use installed declarations and other docs.

The `websearch` tool's provider is pre-selected from `OPENCODE_WEBSEARCH_PROVIDER`
(default `exa`; also `tavily`, `firecrawl`, `parallel`, `tinyfish`, `random`, or
`off` to remove the tool). Without a pre-selection, OpenCode asks a first-use
consent form that the question flow would surface to Discord users, who cannot
pick a provider or supply its credentials; the remembered choice also does not
survive a server restart. Provider keys (`EXA_API_KEY`, `TAVILY_API_KEY`,
`FIRECRAWL_API_KEY`, `PARALLEL_API_KEY`, `TINYFISH_API_KEY`) are optional:
Tavily and TinyFish fall back to keyless access, and empty variables are
ignored. An invalid provider name fails service startup with the allowed values.
Recreate `opencode` after changing these settings.

Native synthetic steering uses `delivery: "steer", resume: false`, preserving the running model/variant and preventing an idle session from starting another turn. Stop cancels inbox entries and pending forms before interrupting without resume, then verifies idle. A lost submission response is reconciled against its message ID; it is never blindly resent. Recovery deadlines measure inactivity, exclude pending questions, and preserve partial source edits.

## Verification

Use Node 26:

```bash
cd opencode
npm ci
npm run build
npm test
cd ../bot
npm ci
npm test
npm run build
```

The opt-in real-server check launches an isolated OpenCode executable, temporary workspaces/state and a local scripted model provider. It requires no paid provider or production credentials:

```bash
# Install @opencode/cli@2.6.7 separately, then provide its executable path.
OPENCODE_V2_BINARY=/absolute/path/to/opencode npm run test:opencode-v2
```

PowerShell:

```powershell
$env:OPENCODE_V2_BINARY = 'C:\path\to\opencode.exe'
npm run test:opencode-v2
```

This check covers native plugin loading, tool exposure, reasoning-effort request bodies, scripted root/child billing, general/explore delegation, background vision QA from a text-only builder (including screenshots, concurrent builder work, stopping and parked-result recovery), questions, live steering, durable notes, bounded titles, compaction, credentials, conversation revert, stopping a parked turn and session teardown. It retains the temporary directory printed in its result for inspection. It does not deploy the bot or test real provider quotas.

For a live throughput check, use the same `OPENCODE_V2_BINARY` with
`npm run test:opencode-v2-throughput` from `bot/`. It selects an available
zero-cost OpenCode model, follows a sequential read task in an isolated workspace,
and compares the live card and final rate with saved server timestamps/token counts.
Set `OPENCODE_THROUGHPUT_MODEL=opencode/model-id` to select another advertised free
model; paid models are rejected. Timing events, progress and `report.json` stay
in the printed temporary directory.

The smoke test uses an isolated Context7-compatible server to verify that both
documentation tools survive the native tool filters and permissions, while an
unexpected tool is removed. Set `OPENCODE_LSP_SMOKE_COMMAND` to a JSON command
array with an absolute executable path, followed by `--lsp` and `--stdio`, to also check
post-edit TypeScript errors and hover results through the real v2 agent loop.
Set `OPENCODE_DOCS_SMOKE_OFFLINE=1` to check that an unavailable documentation
service leaves ordinary builder work operational.

To exercise all four real language servers and the upstream boundary/cancellation
suite in Linux after building the v2 image:

```bash
docker build -t threadsite-opencode:v2-check opencode
docker run --rm --entrypoint sh threadsite-opencode:v2-check -c 'cd /opt/threadsite && THREADSITE_TEST_LANGUAGE_SERVERS=1 npm test'
docker run --rm --entrypoint node threadsite-opencode:v2-check /opt/threadsite/v2/vendor/lsp/test-opencode-lsp.js /opt/threadsite/v2/vendor/lsp
```

The upstream test assertions use POSIX path separators; run that suite in Linux.

## Live free-model end-to-end check

Run `npm --prefix preview run test:free-models` under Node 26 with Docker running.
This opt-in check sends synthetic test prompts to real anonymous OpenCode free
models; it does not log into Discord or use deployment credentials. It verifies
the live catalog's zero-cost tiers before selecting MiMo-V2.6-Flash Free and
GLM-5.3-Flash Free. If either is unavailable, the check fails rather than selecting
a paid model.

Each run creates a separate Compose project, fresh workspaces/state/volumes and
an isolated Forgejo account. It runs production ProjectService creation and
revision, LSP diagnostics/navigation, Context7, questions, delegation, compiler
and static validation, live steering, Git push, publication, document readback and usage
accounting and a real screenshot sent back through the prompt image-input API.
Browser checks exercise the generated website and Three.js game on desktop and
mobile, including WebGL pixels and keyboard input. Compiler output must match
preview; published output may differ only by asset-version URL rewriting.
All containers and test volumes are removed afterward;
source, reports and screenshots remain in the temporary directory printed by
the runner. Free-model availability, rate limits and model compliance can make
this live check fail independently of the deterministic tests.
