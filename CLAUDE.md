# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build / run

From the project root:
```pwsh
.\build.ps1 -Dev          # hot-reload dev (Vite + Tauri)
.\build.ps1 -NoBundle     # just the .exe (~5 min cold, cached after)
.\build.ps1               # .exe + NSIS installer
```

`build.ps1` locates Rust (`%USERPROFILE%\.cargo\bin\cargo.exe`) and the MSVC linker
(`vcvarsall.bat` from VS 2022 BuildTools), runs `npm install` if `node_modules/`
is missing, then drives `npm run build` + `npm run tauri build`. Output:
`src-tauri\target\release\skillmanager.exe`.

There is no test suite, no linter, no formatter configured. Don't add one without asking.

## Releasing a new version ("build & push")

A release lives on its **own branch cut from `main`**, never directly on `main`.
The cycle has two halves: opening the round, then shipping it.

### Opening the round (as soon as a new version is mentioned)

1. **Ask which bump it is** — majeur / mineur / patch — and **propose one** with a
   one-line rationale drawn from the change itself: breaking change or refonte
   d'un flux utilisateur → majeur; nouvelle fonctionnalité ou nouvelle page →
   mineur; correction, ajustement visuel, réglage de défaut → patch. Ask before
   creating anything; the answer decides the branch name.
2. **Cut the branch from an up-to-date `main`**: `git switch main && git pull`,
   then `git switch -c release/vX.Y.Z`.
3. **Bump the version on that branch** in **three** files, kept in lockstep:
   `package.json`, `src-tauri/Cargo.toml` (`[package] version`), and
   `src-tauri/tauri.conf.json`. `src-tauri/Cargo.lock` updates itself on build.
4. Develop on the branch. Commit there as the work goes.

### Shipping it (when the user asks to build the release)

5. **Stop the running app** — the running `skillmanager.exe` locks the output file, so
   the build fails with `Accès refusé (os error 5)` if it's open. Kill it first:
   `Get-Process skillmanager -ErrorAction SilentlyContinue | Stop-Process -Force`.
6. **Build**: `.\build.ps1 -NoBundle` (call it by absolute path —
   `& "c:\DEV\SkillManager\build.ps1" -NoBundle` — the PowerShell working dir
   sometimes drifts). Frontend-only changes still need this (it rebundles into the
   exe); a quick `npx tsc -b` / `cargo check` is a faster pre-flight.
7. **Commit on the release branch**. French message `vX.Y.Z: <résumé>` + a body.
   **No `Co-Authored-By:` trailer and no tool attribution** — the repo owner asked
   for commit messages that carry neither, and `.claude/settings.json` enforces it
   (`attribution.commit: ""`). Don't re-add one by hand.
8. **Push the branch** (`git push -u origin release/vX.Y.Z`), then **merge it into
   `main`** (`git switch main && git merge release/vX.Y.Z`) and push `main`. This is
   a solo repo — no PR, no review; the merge is local. Both pushes need a fresh,
   explicit user go-ahead for *this* round (the auto-mode classifier blocks an
   unprompted push to the default branch).

Builds are **Authenticode-signed**: open a SimplySign Desktop session *before*
building or `-Package` stops with an explicit error (the key lives in Certum's cloud
HSM). Note that `tauri build` signs `skillmanager.exe` and then restores the
pre-patch, unsigned binary once bundling ends — only the copy inside the NSIS
installer keeps its signature — so `-Package` re-signs the standalone exe before
zipping it. See `docs/signature-code-windows.md`.

When the round ends in a **published GitHub release**, build with `.uild.ps1 -Package`
and attach **both** assets: the NSIS `…-setup.exe` *and*
`SkillManager_<version>_x64_portable.zip`. The zip is what the in-place self-update
downloads (`app_updater.rs`); a release without it falls back to running the installer —
exactly the uninstall/reinstall experience the in-place path exists to avoid.

Defaults that ship by default (changed from the originals): PR-status polling
(`polling.enabled`) is ON; adding a marketplace (the AddMarketplaceDialog) sets both
`autoUpdate` and `track_prs` ON; and marketplace PR tracking also auto-enables on forge
push rights (`can_push`) even when the `track_prs` flag is off. The review notice
(`ui.notifications.pr.review`, see `review_poller.rs`) is ON too.

## Hard constraint: standalone .exe, no runtime deps

The shipped artifact is `src-tauri\target\release\skillmanager.exe` and it must run on a
machine with **no Python, no git, no gh CLI, no Claude CLI, no Rust, no Node**. All
operations on GitHub go through `reqwest` against the REST API. All filesystem mutations
on the Claude install go through Rust stdlib + `walkdir`/`zip`. Never add a code path
that shells out to `git`/`gh`/`claude`, and never add a runtime dep that the Tauri
bundler can't pack into the single .exe.

One deliberate exception: the token-consumption tab runs the `token-usage.py` hook's
own interpreter and script (`token_usage::run_ingest`) to build or update
`~/.claude/usage/usage.db`. Python is a prerequisite of that hook, not of the app —
without it the tab still reads an existing database and exports it.

`Cargo.toml`'s release profile (`opt-level = "s"`, `lto = true`, `codegen-units = 1`,
`strip = true`, `panic = "abort"`) is tuned for binary size — keep it that way.
`reqwest` uses `rustls-tls` (no OpenSSL dep). If you add a crate, prefer ones that
are pure-Rust and don't pull in C libraries.

## Mental model

The app is a GUI over **Claude Code's plugin install state**. Every important file it reads/writes lives under `%USERPROFILE%\.claude\`:

| File | Purpose | Module |
|---|---|---|
| `~/.claude/plugins/installed_plugins.json` | per-plugin install records | `installer.rs` |
| `~/.claude/plugins/known_marketplaces.json` | registered marketplaces (incl. `autoUpdate` flag) | `marketplace_installer.rs` |
| `~/.claude/plugins/cache/<mp>/<plugin>/<version>/` | actual extracted plugin contents | `installer.rs` |
| `~/.claude/plugins/marketplaces/<name>/` | extracted marketplace repo | `marketplace_installer.rs` |
| `~/.claude/settings.json` → `enabledPlugins["<plugin>@<marketplace>"]` | enable/disable | `plugin_state.rs` |
| `~/.claude/skills/<name>/` | standalone user skills | `local_scanner.rs` |

### Portable install layout (own files)

The app's own state is **portable** and sits next to `skillmanager.exe` — the
distribution model is "zip the SkillManager directory and move it". `config::exe_dir()`
resolves the directory of the running exe; `config::app_settings_dir()` returns
`<exe_dir>/config`, `config::logs_dir()` returns `<exe_dir>/logs`. Both are created on
first access. In dev (`cargo tauri dev`), `exe_dir` is `src-tauri/target/debug/`, so
config and logs land there.

```
SkillManager/
├── skillmanager.exe
├── update/                    ← self-update scratch: the freshly downloaded binary,
│                             then the replaced one until the next launch can
│                             delete it (created on demand, swept at startup)
├── staging/                   ← add-flow scratch: the source being added (copied
│                             folder, or extracted zipball) until it is either
│                             committed to its destination or abandoned; swept
│                             at startup, so nothing outlives its session
├── config/
│   ├── config.properties      ← token + polling + UI prefs (Java-style key=value)
│   ├── logging.properties     ← logger config (enabled, level, max files)
│   ├── marketplaces.json      ← list of registered marketplaces
│   ├── gitea.json             ← registered Gitea instances (tokens stay in the vault;
│   │                             the internal AlmaviaCX host defaults to
│   │                             `insecureTls: true` — internal CA)
│   ├── notifications.json     ← the bell's notification history (50 max)
│   ├── pr_history.json        ← rolling list of admin-opened PRs
│   ├── pending_prs.json       ← PR drafts awaiting merge
│   ├── pr_review_seen.json    ← PRs awaiting your merge already announced
│   │                             (`review_poller.rs`), with the day each was
│   │                             last seen
│   ├── skill_baselines.json   ← per-skill-folder sync references (`skill_watch.rs`)
│   ├── skill_new.json         ← skills created locally, not yet pushed
│   ├── skill_deleted.json     ← skills deleted locally, removal not yet pushed
│   ├── plugin_versions.json   ← memoised manifest versions of *not installed*
│   │                             plugins (6 h TTL); survives a restart so the
│   │                             first sweep after launch re-probes nothing
│   └── usage_index.json       ← parsed-transcript cache (`usage_audit.rs`)
└── logs/
    └── skillmanager.YYYY-MM-DD.log
```

**Don't install into a synced folder** (OneDrive, Dropbox, a redirected Desktop).
Every write under `config/` and `logs/` then goes through the cloud filter driver
and schedules an upload — a cost that shows up as system load with nothing
attributable to `skillmanager.exe`. `atomic_write_json` / `properties::write_atomic`
skip byte-identical rewrites specifically to keep this bounded, but the right fix
is to keep the directory out of the sync root.

The two `.properties` files are hand-editable; restart the app to pick up changes
made outside the Settings page. The properties parser is intentionally minimal
(no multi-line values, no `\uXXXX` escapes) — see `properties.rs`.
`save_settings` **overlays** the keys it owns onto what is already on disk rather
than rendering the file fresh, so a hand-added key — or a one-shot migration
marker such as `gitea.acx.tls.default.applied` — survives the next save. Without
that, the marker vanished and its migration re-ran on the following launch,
undoing whatever the user had changed in between.

On first run, if a legacy `%APPDATA%/SkillManager/settings.json` is found and the
portable `config.properties` does not yet exist, the legacy blob is migrated once
(guarded by a `OnceLock` so it never re-runs). Don't reintroduce code paths that
write to `%APPDATA%` — everything goes through `config::app_settings_dir()`.

### Logging

`logger::init()` runs at the top of `lib::run()` and wires `tracing` to a daily
rolling file (`tracing-appender`) under `<exe_dir>/logs/`. The level filter is
scoped to `skillmanager_lib=<LEVEL>` so dependency chatter stays quiet at
DEBUG/TRACE. When `logging.enabled=false`, output drops to stderr at WARN+ only —
do not assume file logging is always on. The `WorkerGuard` returned by the
non-blocking writer is stashed in a static so it lives for the whole process;
forgetting to hold a guard loses the tail of the log on shutdown.

Frontend logs reach the same file via the `logging_log` Tauri command (see
`src/lib/logger.ts`). Use `createLogger("<target>")` rather than `console.*` for
events that should survive a session — `console.*` only lives in devtools.

### Marketplace = index, not container

A marketplace repo holds `.claude-plugin/marketplace.json` listing plugins. **Each plugin's
`source` points to where the plugin actually lives** (almost always a different GitHub
repo). So installing a plugin means: read marketplace.json → resolve plugin's
`source.repo`/`source.ref` → download *that* repo's zipball → extract to the cache path.
Don't conflate "install marketplace" (clone the index) with "install plugin" (fetch the
plugin's own repo). `installer.rs` and `marketplace_installer.rs` are separate for this
reason.

### Tray mode releases the UI

`ui.tray.release.ui` (on by default, alongside `ui.tray.close.to.tray`) makes
closing the window **destroy** it rather than hide it, so its WebView2 processes
go away: ~470 MB resident drops to ~37 MB. `RunEvent::ExitRequested` in
`lib::run` then keeps the process alive on the tray icon alone — it prevents the
exit only when `code.is_none()` (the last window closing), so `AppHandle::exit`
from the tray's Quit item or the self-updater still works. `tray::ensure_main_window`
rebuilds the window from the same `tauri.conf.json` entry, keeping the label
`main` so `capabilities/default.json` still applies.

The consequence for new code: **nothing user-visible may depend on the frontend
being alive.** Background work belongs in Rust — that is why PR polling moved to
`pr_poller.rs`, and why marketplace/plugin detection moved to `catalog_poller.rs`.
Note the trap the latter fell into: a TanStack `refetchInterval` does not merely
slow down when the window goes away, it *stops existing* along with the query.
Before adding a `setInterval` in the frontend, ask whether it
needs to keep running once the window is gone; if it does, it goes in Rust and
reaches the UI through a Tauri event.

### Refresh flow (the heart of the app)

`commands::sweep_remote` is the single pass. It has **two callers** — the `refresh_all`
command and `catalog_poller` — and a process-wide mutex keeps them from overlapping
(step 1 re-extracts marketplace directories in place). It:

1. For each marketplace flagged `auto_update` and installed → re-pull only if remote SHA
   differs (`marketplace_installer::auto_update_if_changed`).
2. `local_scanner::build_marketplaces_from_settings(...)` → builds `Marketplace` objects
   from local state, scanning install paths and falling back to directory marketplaces.
3. For each marketplace with a `source_repo` → fetch its registry
   (`marketplace_remote::fetch_marketplace_plugins`) and merge with local install state
   via `merge_local_remote` (sets `latest_version`, `source`, recomputes `InstallState`).
4. For each installed plugin with a source → **one** recursive git-tree read
   (`github_client::list_tree`) yields the whole repo file list *with every blob's git
   SHA*, plus the commit the ref points at. That single call answers three questions:
   which skills the remote has, what each of them contains, and whether the repo moved
   since install (`Plugin::remote_content_changed`).
5. `feed_skill_watch` hands `skill_watch` both halves — what is on disk, what the remote
   holds — and it settles every folder's `SkillSync` status.

The sweep is **bounded on three axes**, because it used not to be. A catalogue
like `claude-plugins-official` lists 168 plugins and step 3 probes a manifest for
every one of them that carries a source; each read that has to time out costs
seconds, so an offline machine turned one refresh into hours — with the UI
spinner spinning throughout, since a finished sweep is its only end condition.
The three bounds, in the order they bite:

- **A circuit breaker per host** (`github_client::send_read` / `HostHealth`).
  Two consecutive transport failures write a host off for 90 s and every
  subsequent *read* against it returns `Error::Unreachable` without touching the
  network. It guards reads only: a user-initiated write always goes out and
  reports the forge's real error. A short-circuited read is still a *failed*
  read, so `remote_ok` stays false and the local view is kept. A `403`/`429`
  carrying `x-ratelimit-remaining: 0` (or a `retry-after`) trips it too, for as
  long as the header says. `reset_host_health()` clears every tally and is what
  a **forced** refresh calls, so "reconnect the VPN, press Rafraîchir" works
  there and then.
- **A 75 s budget on the remote half** (`SWEEP_BUDGET_SECS`). Past it the sweep
  stops making *new* remote calls and returns what it has. Marketplaces are
  visited **installed-first**, so a large catalogue nobody installed from cannot
  spend the budget ahead of the two the user actually works in.
- **A cap on not-installed manifest probes** (40 per pass) plus a 6-hour memo
  keyed on `host|repo|ref`. An installed plugin's version drives the "obsolète"
  badge and is never capped or memoised; a not-installed one only decides what a
  catalogue row reads, and paying hundreds of requests every half hour for that
  label is what made the sweep expensive in the *online* case.

Two callers, **one pass**: `commands::sweep_or_reuse` is the door both the
frontend command and `catalog_poller` come through, and it hands back the last
result while it is younger than `SWEEP_REUSE_SECS` (45 s). The mutex only ever
serialised those two; it never stopped them being duplicates — the poller
finished a sweep, emitted `catalog-changed`, and the frontend answered by asking
for the same sweep again.

`refresh_all` takes a **`RefreshMode`**, and picking the right one is what keeps
a click responsive:

- `auto` — a background trigger. Answerable from the reuse window.
- `local` — this app just changed the install state on disk (install,
  uninstall, enable/disable, marketplace added, skill deleted). The window is
  bypassed (a reused result predates the marketplace you just added, which is
  exactly how an added marketplace ends up appearing nowhere) **and** the
  manifest probes for not-installed plugins are dropped entirely. Those probes
  were 22 s of a measured 24 s sweep — 40 sequential reads whose only product
  is whether a catalogue row reads "1.2.0" or "version inconnue" — so every
  install used to freeze the tree for that long. Versions already memoised are
  still served, so the mode acquires no new labels rather than losing the ones
  it had; the next poller pass fills them in.
- `user` — the Rafraîchir button (sidebar or tray). Full probing, and every
  host's failure tally is cleared.

`forceRefresh(qc, mode)` in `hooks/useRefresh.ts` is the frontend door, and it
defaults to `local`; a pending `user` is never downgraded by a `local` that
lands before the query runs. Nothing invalidates `["refresh"]` directly after a
local change — `useBulkRunner` routes that key through `forceRefresh` for the
same reason.

**One sweep runs at a time, but the loser no longer waits it out.** The
process-wide mutex is still there (step 1 re-extracts marketplace directories in
place, and a concurrent reader would see a half-empty marketplace), but a
`SweepPriority::Foreground` sweep — a click, or the refresh behind one —
announces itself *before* queueing, and a `Background` one holding the lock
reads that and stops making new remote calls. It is the same exit as running out
of budget, a path that already returns a usable partial view, so the waiting
sweep gets the lock in seconds instead of up to a minute. Two foreground sweeps
still serialise in full: neither is disposable. And a background sweep that did
wait re-tests the reuse window on the far side of it — the pass it queued behind
usually just answered its question.

**The sweep is not the only thing that may update the view.** A click's own
outcome is applied to the store immediately (`markPluginInstalled` /
`markPluginUninstalled` / `markPluginEnabled` in `stores/app.ts`), and the sweep
overwrites the whole tree behind it. Keep those patches to what the click
certainly did: a freshly installed plugin's *skills* are left to the local
scan — guessing them would put rows in the tree that may not exist.

The sweep also **deafens both filesystem watchers while it runs**.
`claude_watch::quiet_guard` is held across `auto_update_if_changed`: re-extracting
a marketplace rewrites `~/.claude/plugins/`, the watcher reported that as an
outside change, and the refresh it triggered made the same writes again.
`skill_watch::quiet_guard` is held across the **whole** sweep, because the sweep
walks every plugin directory and the user's `skills/` and reads every file it
compares — those reads came straight back as events, and `rescan` called any of
them a change to the *set* of skill folders, which is a `skills-tree-changed`,
which is another refresh. Measured on a shipped build: a sweep started exactly
45 s after the previous one finished, forever, which is the reuse window
lapsing — the loop had not stopped, it had merely gone quiet in the log.
`rescan` now counts a tree change only inside a `skills/` directory, not anywhere
under a plugin root (which matched the root itself and every file outside
`skills/`), and `useBackendEvents` keeps a 15 s floor between two refresh
invalidations as a backstop.

Two invariants worth keeping:

- **A failed remote read is never an empty one.** `fetch_marketplace_plugins` and
  `fetch_plugin_skills` both report whether they actually read anything
  (`remote_ok` / `RemoteSkills::known`). Conflating the two makes every installed
  plugin look removed upstream and every installed skill look like a local addition.
- **Local and remote are matched on `marketplace_remote::skill_key`** — the folder path
  under `skills/`, lowercased — never on `Skill::name`, which is the frontmatter `name:`
  locally and the folder basename remotely. When those diverge the same skill appears
  twice.

Network work happens in the Rust command layer, never on the UI thread. The React side
consumes it via TanStack Query (`src/hooks/useRefresh.ts`), whose interval is now only a
safety net — see `catalog_poller`.

### Adding a marketplace: the forge comes from the URL

`AddMarketplaceDialog` reads the provider off the pasted URL
(`commands::guess_forge_for_url`), it does not take it from the toggle. The
toggle defaulted to Gitea and `owner/repo` parses identically on both forges, so
pasting a `github.com` URL without noticing registered the marketplace against
the internal Gitea instance and tried to download the repo from *there* — the
mismatch stayed invisible until the archive request. A host matching neither
`github.com` nor a registered Gitea instance blocks the dialog rather than being
guessed at. The branch likewise comes from the repo
(`commands::resolve_default_branch`), never from a hard-coded `main`.

### Admin upload (no git binary)

`admin::submit_changes` performs: `POST /git/refs` (create branch) → **one** recursive
`list_tree` read → `github_client::apply_file_ops` → `POST /repos/{owner}/{repo}/pulls`.
If you add new admin operations, follow the same Contents-API + PR pattern; never
introduce a code path that requires `git` on the user's machine.

**Nothing here goes one-request-per-file, and that is the point.** It used to: a GET for
each file's blob SHA (through `get_file`, which downloads the whole file to derive it)
plus a PUT to write it — 182 sequential requests for a 91-file PR over a VPN-gated
Gitea, where a single dropped connection aborted the lot via `?` and left an orphan
branch with no PR. So:

- **SHAs** come from one `list_tree` call, which returns every blob's git SHA and is
  ETag-cached on the immutable commit SHA (it cannot go stale). A `truncated` tree or a
  read failure falls back to per-file lookups — never to guessing, since "absent" would
  silently turn an update into a create.
- **Writes** go through `apply_file_ops`, which on **Gitea** batches into ChangeFiles
  (`POST /repos/{repo}/contents`, an array of `{operation, path, content, sha}`, one
  commit per call) and on **GitHub** keeps the per-file loop — GitHub has no equivalent
  endpoint, and the Git Data API is a different write model. Batching also subsumes the
  `path_has_dot_segment` workaround, since the path travels in the body.
- **Chunking is not optional.** These Gitea instances sit behind a reverse proxy, and
  nginx's `client_max_body_size` defaults to 1 MB; base64 inflates content by 4/3, so a
  91-file batch is ~1.9 MB and would 413. `apply_file_ops` splits on a byte budget, and
  `gitea_apply_chunk` halves again on an actual 413 — down to falling back to the
  per-file endpoint for a single oversized op. A 413 is refused by the proxy before
  Gitea sees the body, so re-sending the halves is safe.

Duplicate paths in one batch are collapsed to the last occurrence: every op is resolved
against the same pre-batch tree, so sending a path twice would write the second with a
SHA the first already invalidated.

`admin_drafts::prepare_upload_skills` is the one entry point for skill changes on a
plugin: adds, updates **and whole-skill removals** (`BulkUploadArgs::removals`) in a
single draft, with **one** manifest bump for the batch. Keep it that way — two PRs on
the same plugin repo would both bump the manifest and `detect_conflicts` would flag
them against each other. `prepare_upload_skill` (singular) is a thin wrapper over it,
and `prepare_delete_skill` remains for the one-off delete path.

The manifest bump is unconditional, so the draft must refuse an empty batch
*before* it: a removal the repo no longer holds resolves to zero file ops, and
falling through published a release whose entire diff was a version bump.

## Module map (only the non-obvious bits)

### Rust backend (`src-tauri/src/`)

- `frontmatter.rs` — minimal YAML-frontmatter parser. Only `name`/`description`/`type`
  are used. If you need richer YAML, weigh that against the binary-size constraint.
  Two writers, and picking the wrong one destroys data: `update_frontmatter`
  re-renders the whole block from the parsed map, so a nested `metadata:` mapping
  comes back out as literal `metadata.version:` keys; `set_fields` edits the raw
  lines and leaves everything it was not asked to change alone. Anything writing
  into a file the user did not author goes through `set_fields`.
- `add_flow.rs` — the one add path, for a plugin or a skill, from a repo URL, a
  local folder, or nothing at all (a blank scaffold). It works in **two** steps,
  and that is what lets it *propose* completing missing metadata rather than
  refusing the source: `stage_*` materialises the source under
  `<exe_dir>/staging/` and `inspect` reports what it found and what is missing;
  `commit` writes the validated metadata into that copy and only then puts it in
  place. The user's own folder is never touched — it is the staging copy that
  gets completed. Required fields are `name`+`description` for a skill (a
  `version` is offered, never demanded) and `name`+`version`+`description` for a
  plugin, the same rule `admin::validate_plugin_manifest` applies at publish
  time. A plugin always names a destination marketplace: the cache is keyed by
  marketplace, and nothing else makes Claude Code load it.
- `properties.rs` — minimal Java-style `.properties` parser/serializer used for
  `config.properties` and `logging.properties`. Scalars only; reach for JSON for lists.
- `config.rs` — paths (`exe_dir`, `app_settings_dir`, `logs_dir`), the `Settings` /
  `UiPrefs` / `LoggingConfig` structs, and the load/save split between
  `config.properties` (scalars) and `marketplaces.json` (the list).
- `logger.rs` — boots the `tracing` subscriber against `<exe_dir>/logs/`. `init()` is
  idempotent. The filter names **both** `skillmanager_lib` and `frontend`:
  `logging_log` emits under the latter, so a filter naming only the crate
  silently dropped every line the React side sent, and the file logging
  `lib/logger.ts` exists to provide recorded nothing. `purge()` handles the Windows file-lock case by truncating in place when
  removal fails. `tail()` powers the in-app log viewer.
- `github_client.rs::extract_zipball` — strips the top-level `<repo>-<sha>/` folder
  GitHub adds, and uses the `\\?\` long-path prefix on Windows (via `long_path()`) to
  bypass MAX_PATH. Don't replace with a naive zip extract loop.
- `github_client.rs` — clients are **pooled** by (provider, host, TLS mode, token):
  building a `reqwest::blocking::Client` spawns an OS thread with its own tokio
  runtime and an empty connection pool, and `refresh_all` builds several per run.
  Read-only JSON GETs go through `get_json_cached`, which adds `If-None-Match` and
  serves the cached body on `304` — it never skips the request, so it cannot go
  stale. Route new read endpoints through it; leave writes on `request()`.
- `installer.rs::rmtree_robust` — handles read-only files and long paths on Windows.
  Use this everywhere we delete a plugin/marketplace folder, not `std::fs::remove_dir_all`
  directly.
- `plugin_state.rs` — `~/.claude/settings.json` contains many unrelated keys (hooks,
  theme, etc.); always do a partial update preserving everything else.
- `pr_poller.rs` — background thread polling open PR statuses, emitting
  `pr-status-changed` and raising the native toast itself when no window was
  visible to show the in-app one. Re-reads settings each tick, so the Settings
  page's toggle/interval take effect without a restart.
- `review_poller.rs` — "Nouvelle PR à valider": every 5 minutes, the PRs of
  others that the user can **merge** (`collect_tracked_prs` in
  `TrackMode::ReviewQueue`), diffed against `pr_review_seen.json`. Same split as
  `pr_poller`: a visible window gets `pr-review-requested` and toasts in-app;
  otherwise this thread raises the native toast **and** writes the bell's history
  (`notification_history::add`), and the event's `announced` flag tells a
  hidden-but-alive webview to re-read it rather than toast again. The first pass
  with no record seeds silently, and only once it has something to record —
  an offline first pass would otherwise write an empty set and the next, online
  one announce every PR already open. An entry outlives its PR's absence by
  30 days, so a repo unreachable for one pass does not get its PRs announced
  twice. `ReviewQueue` ignores `track_prs` and lists a repo only when the user
  can merge into its default branch: honouring the flag would list every plugin
  repo of a large catalogue every few minutes, for no reviewer.
  **"May merge" is `GitHubClient::can_merge`**, i.e. Gitea's own
  `user_can_merge` on the base branch (merge whitelist and teams included). It
  replaced a hybrid that read only the *approvals* whitelist and otherwise fell
  back to push rights — which every contributor has, since PR branches are
  pushed into the target repo — so the badge and "Demandes à valider" went to
  everyone. It fails closed, and is not read through `get_json_cached` (nothing
  says Gitea's ETag follows a whitelist change). GitHub keeps push rights.
  `Marketplace::can_merge` carries the same answer for the marketplace repo,
  next to `editable`.
- `app_updater.rs` — self-update **in place**, and only on a user gesture:
  downloads the release's portable binary, renames the running `skillmanager.exe`
  into `<exe_dir>/update/` (Windows allows renaming a running image, never
  overwriting it), then renames the new one onto the install slot. Two atomic
  same-volume renames, no installer, no uninstall; the session keeps running the
  old code and the new build takes over at the next launch. `config::exe_path()`
  is cached at startup precisely so post-rename resolutions still name the
  install slot. The NSIS installer is only a fallback (read-only install dir, or
  a release with no portable asset) and even then runs `/S` silent.
  `apply_update` takes a process-wide `try_lock` and refuses (rather than
  queues) a second run: it writes to a fixed scratch path and renames the
  running image aside, so two overlapping runs could delete each other's
  verified binary or rename a half-written one onto the install slot. The
  frontend's own "already installing" flag cannot hold that line — it dies with
  the webview, and tray mode destroys that on every close.
  `download()` streams in 64 KB chunks and reports through `ProgressFn`
  (`(UpdatePhase, downloaded, total)`) — a callback rather than an `AppHandle`,
  so this module keeps no `tauri` dependency. `latest_version` is normalised
  (leading `v` stripped) at the boundary, since it is printed next to
  `CARGO_PKG_VERSION`, which has no prefix. `fetch_releases()` is the separate
  read behind the in-app release-notes panel: `check_for_update` only ever sees
  `/releases/latest`, so the notes of the version you are *running* were
  otherwise unreachable.
  `release_by_tag` resolves **any** published release into the same
  `AppUpdateInfo` a check produces, which is the whole of "reinstall an older
  version": the swap, the signature check and the events are the ones already
  there, minus the question of whether the version is newer. `fetch_releases`
  reports `installable` per release so a release shipping only an installer
  offers no button it could not honour.
- `update_poller.rs` — background thread **checking** on a timer, and **once at
  startup** (`STARTUP_DELAY_SECS`, short enough to land while the window is
  still being read). The startup check honours `update.auto.enabled` like every
  other: switching it off means "do not go and ask", and a launch is no
  exception — the Settings button still checks on demand.
  (`update.auto.enabled`, `update.auto.interval.hours`). It detects and
  announces; it downloads nothing. Release-only: a no-op in debug builds so it
  never offers to swap a binary into `target/debug`. Emits `app-update-available`
  and raises the native toast itself when no window was visible — once per
  version for the toast, every tick for the event (a window opened later needs
  it). It also keeps the pending release in a static, readable through
  `app_update_available` — the tray destroys the window, and the announcement
  that raised the banner may be hours old; `app_apply_update` clears it once the
  offer has been taken. Dismissal lives in the same place (`app_update_dismiss`)
  for the same reason: a store-only dismissal would come straight back on the
  next window rebuild. `app-update-ready` and `app-update-progress` belong to
  the user-triggered path and are emitted by `commands::app_apply_update`, which
  also calls `notify_staged` — the download outlives the window, so the "restart
  to finish" toast cannot depend on a webview being alive.
- `authenticode.rs` — `WinVerifyTrust` wrapper gating the update path: the
  downloaded binary must carry a valid signature issued to `EXPECTED_SIGNER`, or
  it is deleted and the swap never happens. Chain validity alone would not do —
  any trusted code-signing certificate satisfies it, and those are purchasable.
  Renewing the certificate means updating `EXPECTED_SIGNER` here *and*
  `certificateThumbprint` in `tauri.conf.json`.
- `skill_watch.rs` — owns each skill folder's `SkillSync` status (`synced` /
  `modified` / `outdated` / `new` / `deleted` / `unknown`).
  **`modified` and `outdated` are the same difference with opposite causes**, and
  conflating them was a real bug: the remote tree is read at the plugin's tracked
  ref (branch HEAD) while the local copy is the version actually *installed*, so
  every upstream release turned every skill in the plugin amber — and
  `is_actionable` then offered them all up in the Changes tab, one click from
  pushing the older content back over the release that superseded it.
  `synced_sig` is the discriminator: a folder still hashing to the last
  signature confirmed against the remote was not touched here, so the difference
  is upstream's (`outdated`, not pushable, wants a plugin upgrade). Anything else
  is a real local edit (`modified`). Apply the same test in `rescan`, or a stray
  filesystem event relabels an `outdated` folder as the user's work.
  **The watcher triggers, the refresh decides**: a filesystem event only re-hashes *metadata* (path + size + mtime) and
  moves the folder to `modified` optimistically — no bytes, no network; the sweep
  then settles it exactly by comparing `content_sig` (relative path → git blob SHA)
  against the remote tree. `content_sig` does read bytes, so it is gated behind the
  metadata hash — an unchanged `meta` reuses the cached `sig`, and a steady-state
  sweep reads nothing. `synced_sig` (the last signature confirmed equal to the
  remote) is what keeps the verdict meaningful while the forge is unreachable.
  Changing what any of the three hashes means requires bumping `BASELINE_VERSION`.
  It watches **plugin roots**, not individual skill folders: `<plugin>/skills/<new>/`
  is an event in `<plugin>/skills/`, and watching only the leaves meant additions
  were invisible. A baseline is pruned when its folder leaves the watched set, never
  merely because the directory vanished — that record is the only evidence
  distinguishing "you deleted this" from "never installed here".
  A deletion the app performs itself (`delete_skill_local`) goes through
  `mark_deleted`, which sets the status *and* records the folder in the persisted
  `pending_deleted` set. Both halves are needed: the watcher alone would report a
  vanished folder as `modified` (it hashes an empty tree), and a sweep that could
  not reach the forge produces no `MissingLocal`, so the folder would leave the
  watched set and its baseline would be pruned — losing the deletion for good.
  It is cleared by `mark_synced` (a PR was opened), `forget_under` (the plugin was
  removed), `forget` (see below), and by the sweep itself once the forge confirms
  the skill is not there: `sync` takes `remote_known_roots`, and under a root whose
  listing *was* read, absence from `MissingLocal` means there is nothing left to
  remove upstream, so the pending deletion is retired rather than parked forever.
  **A deletion is only a change while the remote still holds the skill.** Deleting a
  folder still flagged `New` undoes a creation, it does not start a removal — so
  `delete_skill_local` routes it to `forget` (drop baseline, status, both pending
  flags) and returns `tracked = false`, which is the frontend's cue that the row
  simply leaves the tree. Marking it `Deleted` instead left a red badge nothing
  could clear and offered a PR whose only real content was a manifest bump.
- `catalog_poller.rs` — background thread running `sweep_remote` on a timer
  (`catalog.poll.enabled`, `catalog.poll.interval.minutes`). It exists because the
  frontend's `refetchInterval` is paused while the window is hidden, and in tray mode
  the window is *destroyed* — so upstream detection did not slow down, it stopped.
  Emits `catalog-changed`; raises the native toast itself when no window was visible.
  It deliberately does **not** write the taskbar badge (see `taskbar.rs`).
  It also brackets every tick with `catalog-sweeping` (`true` then `false`), which
  is what puts the background sweep on the status bar. Neither of the events it
  already had could do that job: `refresh-progress` says what the sweep is
  reading but has no first or last tick to open and close a line with, and a
  tick that changes nothing emits no `catalog-changed` at all — so background
  work was invisible unless it happened to alter something.
- `claude_watch.rs` — watches `~/.claude/plugins/` and `~/.claude/` (non-recursively)
  so a `/plugin install` run from a terminal shows up in ~1 s instead of waiting for
  a window focus. Emits `claude-state-changed` and interprets nothing; the sweep does
  that. Keep it non-recursive: `plugins/marketplaces/` is rewritten by our own
  auto-update, and watching it recursively would make the app wake itself.
- `org_sync.rs` — incremental mirror of the Gitea `Claude` org into the GitHub
  `sforge-labs` org, behind a **hidden** entry point: typing `sforge-labs` in the
  title bar's search field matches nothing, and Enter on the empty result list
  opens the comparison (`SearchBox.tsx` → `stores/orgSync`). It carries the same two
  rewrite rules the one-shot migration used (`scripts/migrate-gitea-to-github.ps1`):
  `acx-cl` → `cl`, and forge references repointed at `github.com/sforge-labs`.
  Rewriting is **byte-level** — decoding to UTF-8 would mangle non-UTF-8 files and
  lose BOMs and mixed line endings.
  **Nothing links a GitHub commit to its Gitea origin but the commit message**, so
  every mirrored commit carries a `Gitea-Source-Sha:` trailer; `anchor_from_message`
  also accepts the `Imported from … at <sha>.` wording the migration script left
  behind, which is what lets the seven already-migrated repos join without a rewrite.
  Reading that anchor **from `HEAD` specifically** is also the divergence test: a
  `HEAD` with no trailer means someone committed straight to GitHub, and the repo is
  refused rather than buried. Commits are replayed one by one through GitHub's Git
  Data API (blobs → tree → commit), which is the only way to keep the original
  author, date and message; `apply_file_ops` cannot serve here, since on GitHub it
  writes one commit per file. The branch ref moves **once, at the end** — a failure
  part-way leaves unreferenced objects GitHub collects on its own, and `main` intact.
- `skill_diff.rs` — one skill compared against its remote copy **before any
  draft exists**, behind the Changes tab's viewer and the Skills tab's
  « Différences ». It reuses the sync watcher's own comparison rather than a new
  one: the local half is `skill_watch::content_entries` (same exclusions, same
  `(path, git blob SHA)` pairs), the remote half the plugin's `list_tree` read at
  its tracked ref, through `client_for_marketplace` — the client the sweep and
  `prepare_upload_skills` use. That is what makes the diff explain the badge
  exactly and describe what the PR will write. Changed files are found from the
  SHAs (`classify`, matched case-insensitively like `skill_key`); only *those*
  blobs are downloaded, and kept in a small memory cache keyed on their SHA,
  which is immutable. A failed remote read is an **error**, never an empty
  listing — the same invariant as the sweep, or every file would read as an
  addition. No source (a plugin its registry does not list yet) is not a
  failure: `remoteKnown: false`, everything is an addition. What the preview
  leaves out is what the draft adds on top: the SKILL.md `version` stamp and the
  manifest bump.
- `usage_audit.rs` — transcripts are append-only, so a cache entry records how far
  it parsed plus a hash of the file head; a file that only grew is parsed from
  that offset instead of whole. `line_may_hold_event` skips the JSON parse for the
  ~99 % of lines that carry no invocation. Changing the cached shape requires
  bumping `INDEX_VERSION`.
- `token_usage.rs` / `token_hook.rs` / `token_export.rs` — token consumption, the
  Audit page's second tab (`?tab=tokens`, `pages/TokenUsageTab.tsx`). **`usage.db`
  has one writer, the SessionEnd hook script** (`src-tauri/assets/token-usage.py`,
  embedded and installed by `token_hook::install`); the app opens it read-only
  (`rusqlite`, `bundled`) and, for the first generation or "Actualiser", runs that
  same script's `ingest` rather than re-implementing ingestion. The table layout is
  a contract between the script and `token_usage.rs`: change both, and bump the
  `# skillmanager-token-usage vN` marker (first line of the script, `MARKER` in
  `token_hook.rs`) so installed copies show up as `Legacy`. `install` refuses to
  touch a `settings.json` that does not parse (`plugin_state::read_settings_strict`)
  and backs up any foreign `token-usage.py` before replacing it. The HTML export
  reads the AlmaviaCX charter from the installed `acx-cr-html` skill (highest semver
  version) and fails explicitly when it is missing.
- `local_scanner.rs::build_marketplaces_from_settings` — also surfaces "orphan"
  marketplaces (installed locally but missing from app settings) so the user can still
  see/act on them.
- `local_scanner.rs::build_local_only_marketplace` — the `Local` pseudo-marketplace,
  holding one group, `Sans plugin`, with every standalone user skill in it. It
  used to mint one fake `Plugin` **per skill**, which claimed a tree depth that
  does not exist (`mon-skill` as a plugin whose only content was `mon-skill`) and
  made the search box list every local skill twice. Anything counting local
  skills must count that group's `skills`, not the marketplace's `plugins`.
- `commands/` — every `#[tauri::command]` handler lives here; register new ones in
  `lib.rs::tauri::generate_handler!`. Wrap meaningful side-effects in
  `tracing::info!` (install/uninstall, PR submission, settings mutations) so they
  appear in the log file users can ship back as a bug report.
- `error.rs` — `AppError` is the single error type returned to the frontend. Wrap new
  failure modes here; don't leak `anyhow::Error` across the FFI boundary.
  `Error::Forge` carries **no hard-coded forge name**: the same `GitHubClient`
  type serves GitHub and every registered Gitea instance, so the old
  `#[error("github: {0}")]` labelled every Gitea 401/403/5xx as a GitHub
  problem — printed under a Gitea heading, telling the user to fix the wrong
  token. Build it through `GitHubClient::forge_err`, which prefixes
  `GitHub: ` or `Gitea (host): ` from the client that made the call; the same
  applies to the 404 → `Error::NotFound` split and to `zipball_error_message`,
  whose "check your token" wording is provider-specific. `Error::Unreachable` is
  the circuit breaker's: a request that was never sent, as opposed to
  `Error::Http`, which is one that failed.

### React frontend (`src/`)

#### The shell: one chrome, panels floating on it

The window is **undecorated** (`decorations: false`) and made of **two surfaces,
not a grid of bordered regions**. Every layout decision follows from that:

- `--chrome` is the châssis. The title bar, the sidebar, the status bar and the
  gutters between panels are the same continuous sheet, and it is the only
  surface that touches the window edge. The sidebar draws no right border and
  the status bar no top border — they read as one because they *are* one.
- `--background` is a sub-window laid on top: the page, each half of a split,
  the update banner. `.panel` (in `styles.css`) is that surface — background,
  a seam-weight `--panel-border`, `--radius-panel`, and `overflow: hidden`,
  which is what makes the rounded corner actually clip. Every menu and tooltip
  inside a page goes through a Radix portal, so nothing that needs to escape a
  panel is rendered inside one.
- `--gutter` (the `p-gutter` / `gap-gutter` / `w-gutter` utilities) is the space
  between two sub-windows and between one and the window edge. `App.tsx` holds
  it in a **single place** — the padding on the column right of the sidebar —
  so nothing else in the tree hard-codes the value.

**A panel that is cut off says so.** `components/ScrollFade.tsx` wraps a
scrollable area and fades its content out over the last ~28 px while there is
more beyond it, top and bottom. It is an *overlay*, never a `mask-image`: a mask
fades the final rows permanently, including once the reader has scrolled to them
and they are the answer being looked for. `wraps` mode leaves the scrolling to a
child (a Radix `ScrollArea`, whose viewport it then watches); otherwise it owns
the `overflow-y-auto` itself. Every long surface goes through it — both halves of
Skills, Changes, Activity, Logs, Audit, the dashboard, and the Help / Release
notes / Settings dialogs.

`<main>` in `App.tsx` is deliberately **not** a panel — the panel is drawn by
what the route renders, so a page can decide its own surface. Every page root
carries `panel`, split pages included: the two halves of a `ResizableSplit` are
**regions of one sub-window**, not two floating side by side, and what divides
them is the handle's 1 px rule (widened on hover), not a gutter. A new page must
carry `panel` on its root, or it will render as bare chrome.

Dark is a neutral near-black with the chrome *darker* than the panels on it —
that contrast, not a heavy border, is what gives a sub-window its edge. A trace
of hue (4 %) is kept so the indigo accent doesn't sit on a dead grey. Inside it, the arrangement is the one dark editors use: **surface for depth,
border for outline**. A card sits three points above the panel (15 % vs 12 %) and
its border is *lighter than the card* (22 %), which is what draws it; a panel
floats on near-black chrome and needs almost nothing, so `--panel-border` stays
at 16 %. Two edges, two jobs — they are deliberately different values.

The long detour to get there is worth knowing: the "borders far too heavy"
complaint was never about any of these values. Tailwind's preflight paints every
element's border `#e5e7eb` (91 % L, near-white) and the `border` utility sets
only a width, so **no theme token reached a Card at all** until the `*
{ @apply border-border }` base rule was added. Three successive lowerings of
`--border` changed nothing, because only `.panel` and a handful of explicit
`border-border` rules were ever reading it. `--input` stays
far brighter, and the scrollbar thumb follows *it* rather than `--border` — both
are controls, and a control has the opposite requirement to a seam.

- `lib/api.ts` — typed wrappers around `invoke()`. Add a new wrapper here whenever you
  add a Tauri command; don't call `invoke()` directly from components.
- `lib/types.ts` — TS mirror of Rust models. Keep field casing consistent
  (`#[serde(rename_all = "camelCase")]` on the Rust side).
- `lib/logger.ts` — `createLogger("<target>")` produces an `{error,warn,info,debug,trace}`
  object that tees to the console **and** the backend log file via `logging_log`. Prefer
  this over `console.*` for anything you'd want in a post-mortem.
- `lib/utils.ts::openExternal` — always go through this for opening URLs; it falls back
  to `window.open` if the Tauri opener plugin is missing a capability.
- `hooks/useRefresh.ts` — TanStack Query bridge for the refresh pipeline; UI components
  consume the resulting query state, not the raw command. It exports
  `forceRefresh(qc)`, which is what every trigger following a local change must
  call — TanStack has nowhere to carry a per-invocation argument, so the flag is
  module-scoped and consumed by the next `queryFn` run. `refetchOnWindowFocus`
  is deliberately **off**: `claude_watch` reports a CLI install within a second
  and `catalog_poller` covers upstream changes with no window at all, so
  alt-tabbing had nothing left to discover and only cost forge traffic. For the
  same reason, never `invalidateQueries(["refresh"])` from a page mount —
  invalidation ignores `staleTime`, and both `["refresh"]` and `["tracked-prs"]`
  are mounted at App level, so it turned every visit to the dashboard into a
  full sweep. Use `refetchQueries({ stale: true })`.
- `hooks/useForgeStatus.ts` — the one place the three connection probes
  (`github-auth`, `github-rate`, `gitea-status`) are declared. Five components
  used to mount them with their own options; a query key with mixed staleness
  refetches on the most aggressive observer's mount, so every dashboard visit
  cost a GitHub `/user`, a `/rate_limit` and one Gitea `/user` per instance —
  the last of them VPN-gated. It is rendered in exactly one place, and that
  place is now `components/StatusBar.tsx` — it was a strip on the dashboard,
  then a block in the sidebar, and each move was made for the same reason: it
  is chrome, identical on every page, read only when something needs fixing.
  The status bar is the first host that is neither in the way of the content
  nor hostage to the sidebar being collapsed.
- `components/TitleBar.tsx` — **the window's title bar**: `decorations` is off
  in `tauri.conf.json`, so Windows draws none and everything the frame used to
  provide lives here. `data-tauri-drag-region` on every *gap* (never on a
  control — Tauri only acts on the element directly under the pointer) is what
  drags the window and what makes a double-click maximise it; `WindowControls`
  is the minimise / maximise / close trio, and the middle one's icon follows
  `onResized`, since maximising raises no event of its own. Close calls
  `close()`, not `destroy()`, so `ui.tray.close.to.tray` still decides what
  closing means. The four permissions this needs (`allow-start-dragging`,
  `allow-minimize`, `allow-toggle-maximize`, `allow-close`, plus the
  `is-maximized` read) are in `capabilities/default.json` — the bar silently
  does nothing without them.
  Besides those, it carries the application's **name** at the far left (moved
  out of the sidebar's head, where it vanished with every collapse — note that
  both the mark and the label repeat `data-tauri-drag-region`, or the title
  would be the one patch of this bar the window cannot be dragged by), and two
  controls: the **search field**
  (`components/SearchBox.tsx`) — a real input, with its results dropping in a
  panel anchored under it; the panel opens on focus, and an empty query lists
  the pages rather than everything, which is what makes clicking it worth it —
  and a round **help button** left of the window controls, round precisely
  because it belongs to the application rather than to the frame. There is one
  search box in the app, so `focusSearch()` is module-scoped, the way
  `forceRefresh` works.
  There is **no menu bar**: Fichier / Affichage / Aide were tried and removed.
  What they held lives where it is used — Paramètres at the foot of the sidebar,
  theme and density in Paramètres → Apparence, the release history behind the
  version in the status bar, the fold on the sidebar's own handle. The shortcuts
  are implemented in `App.tsx`'s keydown handler and always were: they work with
  nothing open, which is why removing the menus cost none of them. The one thing
  that did go is **Quitter** — `app_quit` is still there, still correct (it
  passes an exit code, which is what lets the tray guard in `lib.rs` release the
  process), but nothing in the window calls it any more; the tray's Quit item is
  the way out.
- `components/Sidebar.tsx` — the nav bar, and the only resizable piece of the
  chrome. What is left in it is navigation, the Rafraîchir button at the top and
  a Paramètres row pinned at the bottom, under a rule and outside the scrolling
  nav so it stays put however long that list gets; the search box moved to the
  title bar, theme and density to Paramètres → Apparence. Paramètres is a
  button, not a NavLink — settings are a dialog, not a route — wearing the same
  row as its neighbours. Width is free between `SNAP_WIDTH` (180) and `MAX_WIDTH` (380), and
  **the handle is the collapse control**: drag under `COLLAPSE_THRESHOLD` (140)
  and releasing folds the bar to icons. The 40 px between the two is a snap zone
  that resolves *upwards* — you cross it deliberately to collapse, you never
  drift into a 150 px bar whose labels are all ellipses. The drag is held in
  local state and written to the store once, on release, so a resize is one
  `localStorage` write rather than one per pointer move; the rendering reads
  `shownCollapsed` / `shownWidth`, not the store, or the bar would not follow
  the pointer. Collapsing leaves `sidebarWidth` **alone** (`ui.sidebar.width` in
  `config.properties`), so re-opening returns to the chosen width, not the
  default.
- `components/StatusBar.tsx` + `stores/progress.ts` — the permanent bar across
  the bottom (36 px), on the same chrome as the sidebar and with no border of
  its own. Its segments carry no dividers either — a hover pill (`my-1
  rounded-md`, never `h-full`, or the fill squares itself off against the bar)
  is what marks a segment out, and a run of rules through chrome that is meant
  to read as one surface only chops it up. It carries the running version
  (clicking it opens the release notes), the forge connection segments (GitHub / Gitea mark, green
  connected, red not), **the one progress slot in the app** — on the right, next
  to `components/NotificationCenter.tsx`, and the one element allowed to give
  way when width runs short, since its label is as long as whatever is running
  and it must never push the bell off the edge. Anything slow registers a
  task in `stores/progress.ts` and the bar renders the winner on priority
  (`publish` > install/uninstall/marketplace > audit/tracking > `refresh`),
  counting the rest as `+N` so its height never moves. The self-update is the
  one thing *not* mirrored into that store: it already has `stores/appUpdate.ts`
  fed by backend events that outlive the window, and the bar reads it directly.
  Two queries are derived from `useIsFetching` rather than wrapped
  (`usage-audit`, `tracked-prs`) — they are owned by their pages and a task
  wrapper would have to be threaded through every call site. The background
  sweep gets its **own** task id rather than sharing the foreground one: the two
  can overlap (a background sweep yields to a foreground one instead of blocking
  it), and one ending would otherwise wipe the other off the bar. `useRefresh`
  clears it on unmount too — tray mode destroys the window mid-sweep and the
  closing `false` then lands on nobody. `withTask()` is
  the wrapper for everything else, and it works outside React, which is what
  matters: install/uninstall live in `mutationFn`s, not in components.
- `hooks/usePrPolling.ts` — gated by `ui.prPollingEnabled` in settings; min interval 15s.
  Its `["tracked-prs"]` timer is additionally gated on `useTrackingView` being
  active. "Invalidate-only, so it is free while you're elsewhere" was wrong:
  `useTaskbarBadge` keeps that query mounted at App level whenever any
  marketplace is tracked, so it was always active and the invalidation always
  refetched — `can_push` + `/user` + a PR listing per tracked repo, and the same
  again per plugin repo, every minute, on every tab.
- `hooks/useBackendEvents.ts` — debounced bridge from the backend's three "something
  moved" events (`skills-tree-changed`, `claude-state-changed`, `catalog-changed`) to a
  refresh invalidation. The backend detects, the frontend only re-asks.
- `stores/skillSync.ts` + `hooks/useSkillWatch.ts` — mirror of `skill_watch`'s statuses,
  seeded from `skill_sync_list` after each refresh and kept live by `skill-sync-changed`.
  The hook no longer *derives* the watched set: it used to filter on `marketplace.editable`
  (i.e. forge push rights), so detection went dark whenever the VPN dropped. Push rights
  gate the push button, never the detection.
- `hooks/useAppUpdateEvents.ts` + `stores/appUpdate.ts` — the update side of the
  UI. The backend detects, the user decides: `startUpdate()` is the **single**
  implementation behind every "Installer" button (banner and Settings card both
  call it), and it re-checks on the way in rather than trusting an announcement
  that may be hours old. `restartNow()` is next to it. `installing` — not
  `progress` — is what says an install is running: it is set synchronously on
  click, and the `app-update-progress` listener drops events that arrive while
  it is false, since event delivery is not ordered against the command's own
  response and a trailing tick would otherwise freeze the bar.
  `components/UpdateBanner.tsx` is the top bar, and it exists to offer an
  *action*: staged (restart button) or available (Installer / Notes de version /
  dismiss). While the download runs it renders **nothing** — the status bar has
  the phase, the bar and the byte counter, like every other long-running
  operation. Two progress bars for the same download, one at each end of the
  window, is the same information competing with itself, and there is nothing to
  act on while it runs. Dismissal applies to the "available" face only and hides
  it outright — the sidebar pill covers `staged`, never `available` — so it goes
  through `dismissUpdate()`, which records it in Rust as well as in the store.
  `components/UpdateProgressBar.tsx` is what is left of that face: the Settings
  card's stacked rendering. It is deliberately **not** an `aria-live` region
  (ticks arrive every 120 ms) — the named `role="progressbar"` plus
  `aria-valuetext` is what carries the value, and the status bar's own bar
  follows the same rule. The banner is a **sub-window stacked above the page**,
  inside the gutter column — not a full-width band across the top: the sidebar
  and the status bar run past it, since those two are the chrome. `App.tsx` is
  still a flex **column** at the root, for the row and the status bar below it,
  so don't turn the root back into a row.
- `components/ReleaseNotesDialog.tsx` + `stores/releaseNotes.ts` — the "Notes de
  mise à jour" panel, opened from Settings → À propos and from the banner. Reads
  `app_release_notes` (the release *history*, newest first) and renders bodies
  through `SkillMarkdown`; `App.tsx` mounts it only while open so the markdown
  chunk stays out of startup.
- `stores/ui.ts` — single source of truth for theme/density/sidebar/polling prefs.
  `stores/theme.ts` is a thin re-export alias kept for legacy imports.
- `stores/notifications.ts` — in-app notifications, in **two** lists. `items` is
  the toast queue (`NotificationStack`), and each entry removes itself after 8 s.
  `history` is what the status bar's bell shows, it is not on that timer, and it
  is why the split exists: a toast raised while the user was on another tab —
  a failed install, a PR link worth clicking — used to be unrecoverable. The ×
  on a toast means "stop showing me this now" (`dismiss`); the × in the panel is
  the one that forgets (`dismissHistory`). `unread` badges the bell and is
  cleared by opening the panel. `components/NotificationCenter.tsx` renders it
  hand-rolled rather than as a `DropdownMenu`: every row carries its own ×, and
  a menu closes on any item activation. The history is **persisted** by
  `notification_history.rs` (`config/notifications.json`) and read back by
  `hydrate()` on mount — memory-only undid most of the point, since the store
  dies with the webview and tray mode destroys that on every close, so the list
  was wiped by the ordinary way of using the app rather than by a restart.
  Writes follow the store instead of gating it: a failed write leaves an entry
  that reappears next launch, which beats a panel that does not answer a click.
  `onClick` is deliberately not persisted — it is a closure, and rebuilding one
  from a stored payload would have the panel offer an action that no longer does
  what it said. `unread` is not persisted either: a badge counts what arrived
  while you were not looking *this session*.
- `pages/` — one file per top-level tab (Overview, Skills, Changes, Suivi
  marketplace, Audit, Activity, Logs; Settings is a dialog). `pages/Admin.tsx` is
  the "Suivi marketplace" tab, on route `/tracking` (`/admin` redirects to it);
  it holds nothing but the PR tracking view. Every PR on a plugin is built from
  the Changes tab, and adding anything goes through `components/AddDialog.tsx`,
  so the old `AdminWizards.tsx` is gone entirely.
  The sidebar groups these into **four** sections — Dashboard, En local, En
  ligne, Traçabilité — because the tabs answer four different questions and used
  to sit in one flat list where "Audit d'utilisation" and "Changements" read as
  neighbours. Collapsed to icons, the headings become a thin rule rather than a
  truncated word, so the grouping survives the collapse.
- `pages/Activity.tsx` + `pages/Logs.tsx` + `lib/activity.ts` — Traçabilité.
  Both pages read the **log files** and nothing else: every meaningful side
  effect already writes a `tracing::info!` line, so there is no second store to
  keep in step and what the page shows is what a bug report would carry.
  `lib/activity.ts` holds the patterns and is shared with the dashboard's
  five-row card, so the two cannot label the same event differently. Note the
  consequence the Activity page states out loud before acting: "vider
  l'historique" is `logging_purge`, i.e. it deletes the logs — there is nothing
  else to clear. The Logs page reads **every file as one journal**
  (`logging_read_all`): `logging_tail` only ever reaches the current file, the
  appender rolls daily, and making the reader pick a file from a dropdown made
  the rotation their problem — a session that started before midnight lives in
  two. The byte budget is spent newest-first, so what is dropped is old history
  rather than what is being read. Its parser keeps lines that match no pattern
  (a panic backtrace, a multi-line message) and attaches them to the entry
  above, since a stack trace is exactly what someone opening that page came for.
  Both tabs read **newest-first**, like Activity — and that is why the parser
  marks continuations (`cont`): `newestFirst` reverses *entries*, never lines,
  or a stack trace would print upside down above the error it belongs to.
  It has a second tab, **Appels API**, over the same lines: `github_client`
  writes one `tracing::info!` per forge round trip under the dedicated `api`
  target (`trace_call`, called from `check` — the one place that knows method,
  URL and status together — plus the 304 and transport-failure paths `check`
  never sees). `logger::level_filter` must name `api` or none of it reaches the
  file. The tab counts today's calls, failures and cache hits, and plots them by
  hour: one series, so one colour and no legend, and the call list underneath is
  the same data as a table.
- `stores/treeSelection.ts` + the `RowCheckbox` in `pages/Skills.tsx` — multi-selection
  in the tree, feeding `components/BulkActionBar.tsx`. Keys are `mp:`/`pl:`/`sk:`
  prefixed, and a **skill is keyed on its folder, the same key the sync watcher
  uses** — so a locally deleted skill stays selectable. The marketplace box covers
  itself plus its *visible* plugins (filters are respected); a plugin box covers the
  plugin alone, never its skills, since the two take different actions. The page
  owns the ordered visible-row list (`setOrdered`) for shift-click, and prunes the
  selection against *every* key so a filter change never silently drops ticks.
  The only filter left on that tree is the install-state one: the tree's own
  search box is gone, finding a skill being the title bar's job now
  (`components/SearchBox.tsx`, which matches a skill's description too — that is
  what makes it a replacement rather than a subset). The one thing that went
  with it is *filtering the tree by text and bulk-acting on the result*, since
  the title bar's search selects a single row rather than narrowing the tree.
- `delete_skill_local` (`commands/mod.rs` → `local_scanner::delete_skill_folder`) —
  removes a skill folder from disk. `classify_skill_folder` is the guard: the path
  comes from the frontend, and `starts_with(cache_root)` alone would also accept a
  version directory or the cache itself. It returns whether the removal is
  pushable — a plugin skill stays listed as `deleted`, a standalone user skill has
  no upstream and simply goes.
- `hooks/useBulkRunner.ts` — sequential, failure-tolerant runner behind every bulk
  action. Sequential is not incidental: `installPlugin` / `setPluginEnabled` rewrite
  the same JSON files, so concurrent invokes race. It never aborts on the first
  failure and invalidates queries **once**, at the end.
- `pages/Changes.tsx` + `lib/changes.ts` — the pending-changes tab. `lib/changes.ts`
  holds the grouping (one group per marketplace+plugin = one PR) so `Sidebar` can
  badge the count without pulling the diff viewer into the entry chunk. Groups whose
  marketplace has no push rights are listed **read-only, never hidden** — push rights
  gate the button, never the detection. Ticks are seeded once per navigation, not on
  every refresh, and are frozen once drafts are prepared so the PR always matches the
  preview.
  A group whose plugin is installed but **absent from its marketplace's registry**
  (`installState: "local_only"`, which `merge_local_remote` only ever sets after
  actually reading the registry — so never a false positive offline) publishes as
  **two** PRs: the content on the plugin's own repo, the registry entry on the
  marketplace's. They are not mergeable into one, and they do not wait for each
  other — `prepare_add_plugin` pins `source.ref` to the plugin repo's default
  branch, never to a commit of the content PR. Two things make that work: the
  content draft takes an explicit `pluginRepo` (without it, a plugin the registry
  does not know falls into the monorepo branch and its skills go to the
  *marketplace's* repo), and the registry draft falls back to the installed
  copy's manifest when the plugin repo does not carry one yet. The app never
  creates a repo on the forge: the user creates it and pastes its URL here.
  The page is a `ResizableSplit`: the group cards on the left, a viewer on the
  right. **Clicking a skill shows its diff at once** (`SkillDiffPanel`, fed by
  `skill_diff`) — the diff used to exist only inside a prepared draft, so
  reviewing a change meant preparing a PR first. The row's checkbox and the row
  itself are separate targets: the tick says what goes in the PR, the highlight
  says what is on screen. « Préparer » adds an « Aperçu de la PR » view (the
  draft's own entries and body, version stamps included); « Retour » drops
  *both* kinds of draft, content and registry.
- `components/FileDiff.tsx` — per-file diff + the split/unified toggle.
  `DiffBody` is the bare viewer (themed, titled) that both `FileDiff` and
  `components/SkillDiffPanel.tsx` render; `SkillDiffPanel` is the pre-draft
  comparison — file tabs with +/- counts, `["skill-diff", folder]` query, which
  `useSkillWatch` invalidates on `skill-sync-changed` so an open diff follows
  the edits. It is imported statically by the (lazy) Changes page and through
  `lazy()` by Skills, which sits in the entry chunk.
- `components/ResizableSplit.tsx` — wraps `react-resizable-panels` with persistent
  layout via `autoSaveId`. Use it for any two-pane page; never grid `[fixed_px]_1fr`
  again — that broke responsiveness on small windows.

## Conventions worth preserving

- All JSON writes that matter go through `installer::atomic_write_json` (write `.tmp`
  then `rename`) — don't write JSON in place. `properties::write_atomic` does the same
  for `.properties` files. Both **skip the write when the bytes already match** the
  file on disk, so callers may re-save unconditionally without generating churn.
- Timestamps in install records use `installer::now_iso()` (UTC, milliseconds, `Z`
  suffix) to match Claude Code's own format.
- New plugins are auto-enabled on install only if `enabledPlugins` has no existing entry
  (mirrors `/plugin install`).
- Domain types live in `models.rs` + `config.rs` (Rust) and `lib/types.ts` (TS). Keep
  these in lockstep, not scattered.
- `serde` derives use `rename_all = "camelCase"` so the Rust → TS boundary doesn't need
  manual translation.
- App-state files (`config.properties`, `logging.properties`, `marketplaces.json`,
  `gitea.json`, `notifications.json`, `pr_history.json`, `pending_prs.json`,
  `pr_review_seen.json`, `skill_baselines.json`,
  `skill_new.json`, `skill_deleted.json`, `plugin_versions.json`,
  `usage_index.json`, `logs/`) sit under
  `<exe_dir>/`. Never write
  to `%APPDATA%` directly — go through `config::app_settings_dir()` or
  `config::logs_dir()`.
- TanStack Query runs with `refetchOnWindowFocus: false` globally (`main.tsx`).
  Opt a query back in only when returning to the window genuinely should refetch
  it, and pair that with a staleTime that matches what the call costs — the
  default fired every stale query, including the multi-request `refresh_all`, on
  each alt-tab.
- Heavy dependency trees sit behind `React.lazy` boundaries (`SkillMarkdown`, the
  Admin and Audit pages, the Settings dialog), with `markdown` and `diff` pinned
  to their own Rollup chunks in `vite.config.ts`. Keep new heavyweight imports off
  the entry chunk.
- Backend events worth keeping in a log file use `tracing::info!`/`warn!`/`error!`.
  Frontend events use `createLogger("<target>")` from `lib/logger.ts`. Don't sprinkle
  `println!` or `console.log` in shipped code — they bypass the log file.
