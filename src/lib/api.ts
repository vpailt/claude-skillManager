// Typed wrappers around `invoke()` so we never write magic command names twice.
import { invoke } from "@tauri-apps/api/core";
import type {
  AddCommitArgs,
  AddInspection,
  AddOutcome,
  AdminDraft,
  AppUpdateInfo,
  ArchivedSkill,
  BulkUploadArgs,
  BumpSuggestion,
  DuplicateSkill,
  ForgeGuess,
  GiteaStatus,
  LocalSkill,
  LogFileInfo,
  LogLevel,
  LoggingConfig,
  Marketplace,
  MarketplaceConfig,
  PendingPR,
  Plugin,
  PRRecord,
  Provider,
  RefreshMode,
  RefreshResult,
  ReleaseNote,
  StageSourceArgs,
  RemoteSkillInfo,
  RepoOutcome,
  Settings,
  SettingsPaths,
  SkillDiff,
  SkillDiffArgs,
  SkillSyncState,
  StagedUpdate,
  StoredNotification,
  SyncReport,
  TrackedPr,
  UiPrefs,
  UninstallInfo,
  UpdateEvent,
  UploadResult,
  UploadSkillArgs,
  UsageReport,
  HookStatus,
  TokenReport,
  TokenUsageStatus,
} from "./types";

export const api = {
  // --- settings ---
  loadAppSettings: () => invoke<Settings>("load_app_settings"),
  saveAppSettings: (settings: Settings) =>
    invoke<void>("save_app_settings", { settings }),
  settingsUpsertMarketplace: (cfg: MarketplaceConfig) =>
    invoke<Settings>("settings_upsert_marketplace", { cfg }),
  settingsRemoveMarketplace: (name: string) =>
    invoke<Settings>("settings_remove_marketplace", { name }),
  deleteMarketplaceCompletely: (name: string) =>
    invoke<Settings>("delete_marketplace_completely", { name }),
  settingsSetToken: (token: string) =>
    invoke<Settings>("settings_set_token", { token }),
  settingsSetUi: (ui: UiPrefs) =>
    invoke<Settings>("settings_set_ui", { ui }),
  settingsExport: () => invoke<string>("settings_export"),
  settingsImport: (payload: string) =>
    invoke<Settings>("settings_import", { payload }),
  settingsPaths: () => invoke<SettingsPaths>("settings_paths"),

  // --- logging ---
  loggingGetConfig: () => invoke<LoggingConfig>("logging_get_config"),
  loggingSetConfig: (cfg: LoggingConfig) =>
    invoke<LoggingConfig>("logging_set_config", { cfg }),
  loggingPurge: () => invoke<number>("logging_purge"),
  loggingTail: (maxBytes?: number) =>
    invoke<string>("logging_tail", { maxBytes: maxBytes ?? null }),
  loggingListFiles: () => invoke<LogFileInfo[]>("logging_list_files"),
  /** `name` empty means the newest file — what the Logs page opens on. */
  loggingReadFile: (name: string, maxBytes?: number) =>
    invoke<string>("logging_read_file", { name, maxBytes: maxBytes ?? null }),
  /** Zip every log file into the user's Downloads folder; returns the path. */
  loggingExportZip: () => invoke<string>("logging_export_zip"),
  /** Every log file as one chronological text — the rotation is not the
   *  reader's problem. Budget spent newest-first. */
  loggingReadAll: (maxBytes?: number) =>
    invoke<string>("logging_read_all", { maxBytes: maxBytes ?? null }),
  loggingLog: (level: LogLevel, target: string, message: string) =>
    invoke<void>("logging_log", { level, target, message }),

  // --- refresh ---
  /** See {@link RefreshMode} — the three modes cost very different amounts. */
  refreshAll: (mode: RefreshMode = "auto") =>
    invoke<RefreshResult>("refresh_all", { mode }),

  // --- plugins ---
  installPlugin: (plugin: Plugin) =>
    invoke<string>("install_plugin_cmd", { plugin }),
  uninstallPlugin: (plugin: Plugin) =>
    invoke<void>("uninstall_plugin_cmd", { plugin }),
  setPluginEnabled: (plugin: string, marketplace: string, value: boolean) =>
    invoke<void>("set_plugin_enabled", { plugin, marketplace, value }),

  // --- marketplaces ---
  installMarketplace: (
    name: string,
    repo: string,
    ref: string,
    autoUpdate: boolean | null,
    provider?: Provider,
    baseUrl?: string
  ) =>
    invoke<string>("install_marketplace_cmd", {
      name,
      repo,
      ref,
      autoUpdate,
      provider: provider ?? "github",
      baseUrl: baseUrl ?? "",
    }),
  uninstallMarketplace: (name: string) =>
    invoke<void>("uninstall_marketplace_cmd", { name }),
  // Uninstall a marketplace and all its installed plugins, but keep it
  // registered (so it can be re-installed). Distinct from
  // deleteMarketplaceCompletely, which also forgets it from settings.
  uninstallMarketplaceCascade: (name: string) =>
    invoke<void>("uninstall_marketplace_cascade", { name }),
  setMarketplaceAutoUpdate: (name: string, value: boolean) =>
    invoke<boolean>("set_marketplace_auto_update", { name, value }),
  checkMarketplaceUpdates: (only?: string) =>
    invoke<{ name: string; updated: boolean; message: string }[]>(
      "check_marketplace_updates",
      { only: only ?? null }
    ),
  /** Which forge a pasted marketplace URL belongs to (and which Gitea instance). */
  guessForgeForUrl: (url: string) => invoke<ForgeGuess>("guess_forge_for_url", { url }),
  /** The repo's own default branch, so nothing is registered against a guessed one. */
  resolveDefaultBranch: (repo: string, provider: Provider, baseUrl: string) =>
    invoke<string>("resolve_default_branch", { repo, provider, baseUrl }),
  parseMarketplaceUrl: (url: string) =>
    invoke<string | null>("parse_marketplace_url", { url }),

  // --- skills / files ---
  listSkillFiles: (folder: string) =>
    invoke<string[]>("list_skill_files", { folder }),
  readTextFile: (path: string) => invoke<string>("read_text_file", { path }),
  writeTextFile: (path: string, content: string) =>
    invoke<void>("write_text_file", { path, content }),
  fileMtime: (path: string) => invoke<string | null>("file_mtime", { path }),
  openInShell: (target: string) =>
    invoke<void>("open_in_shell", { target }),
  openInVsCode: (path: string) =>
    invoke<void>("open_in_vscode", { path }),
  parseSkillMd: (text: string) =>
    invoke<{ fields: Record<string, string>; body: string }>("parse_skill_md", {
      text,
    }),

  // --- github ---
  githubAuthCheck: () => invoke<[boolean, string]>("github_auth_check"),
  githubRateLimit: () => invoke<[number, number]>("github_rate_limit"),
  githubCanPush: (repo: string) =>
    invoke<boolean>("github_can_push", { repo }),
  githubTokenScopes: () => invoke<string[]>("github_token_scopes"),

  // --- gitea ---
  giteaAuthCheck: (baseUrl: string) =>
    invoke<[boolean, string]>("gitea_auth_check", { baseUrl }),
  giteaStatusAll: () => invoke<GiteaStatus[]>("gitea_status_all"),
  settingsUpsertGiteaInstance: (baseUrl: string, insecureTls: boolean) =>
    invoke<Settings>("settings_upsert_gitea_instance", { baseUrl, insecureTls }),
  settingsRemoveGiteaInstance: (baseUrl: string) =>
    invoke<Settings>("settings_remove_gitea_instance", { baseUrl }),
  settingsSetGiteaToken: (baseUrl: string, token: string) =>
    invoke<Settings>("settings_set_gitea_token", { baseUrl, token }),

  // --- org sync (Gitea Claude -> GitHub sforge-labs) ---
  orgSyncCompare: () => invoke<SyncReport>("org_sync_compare"),
  orgSyncPull: (sources: string[]) =>
    invoke<RepoOutcome[]>("org_sync_pull", { sources }),
  orgSyncCancel: () => invoke<void>("org_sync_cancel"),
  giteaGetToken: (baseUrl: string) =>
    invoke<string>("gitea_get_token", { baseUrl }),

  // --- admin ---
  adminSubmitChanges: (args: {
    repo: string;
    baseBranch: string;
    changes: { path: string; content: number[] }[];
    deletions?: string[];
    prTitle: string;
    prBody?: string;
    branchPrefix: string;
  }) =>
    invoke<{ branch: string; prUrl: string; prNumber: number }>(
      "admin_submit_changes",
      { args }
    ),
  adminCollectSkillFolder: (folder: string, targetSubpath: string) =>
    invoke<{ path: string; content: number[] }[]>("admin_collect_skill_folder", {
      folder,
      targetSubpath,
    }),
  adminFetchRegistry: (repo: string, ref: string) =>
    invoke<{ data: Record<string, unknown>; path: string }>(
      "admin_fetch_registry",
      { repo, ref }
    ),
  adminValidateRegistry: (registry: Record<string, unknown>) =>
    invoke<string[]>("admin_validate_registry", { registry }),
  adminDiff: (oldText: string, newText: string, path: string) =>
    invoke<string>("admin_diff", { old: oldText, new: newText, path }),
  adminBumpVersion: (version: string, level: "patch" | "minor" | "major") =>
    invoke<string>("admin_bump_version", { version, level }),
  adminBuildSkillMd: (name: string, description: string, body: string) =>
    invoke<number[]>("admin_build_skill_md", { name, description, body }),

  // --- PR history ---
  // Notification history — the status bar's bell. Persisted in Rust so it
  // survives the webview being destroyed, which tray mode does on every close.
  notificationsList: () =>
    invoke<StoredNotification[]>("notifications_list"),
  notificationsPush: (entry: StoredNotification) =>
    invoke<void>("notifications_push", { entry }),
  notificationsRemove: (id: string) =>
    invoke<void>("notifications_remove", { id }),
  notificationsClear: () => invoke<void>("notifications_clear"),

  prHistoryList: () => invoke<PRRecord[]>("pr_history_list"),
  prHistoryRemove: (repo: string, number: number) =>
    invoke<void>("pr_history_remove", { repo, number }),
  prHistoryClear: () => invoke<void>("pr_history_clear"),
  prHistoryRefreshStatus: (repo: string, number: number) =>
    invoke<string>("pr_history_refresh_status", { repo, number }),

  // --- pending PRs ---
  pendingPrsList: () => invoke<PendingPR[]>("pending_prs_list"),
  pendingPrsUpsert: (item: PendingPR) =>
    invoke<void>("pending_prs_upsert", { item }),
  pendingPrsRemove: (marketplace: string, plugin: string, action: string) =>
    invoke<void>("pending_prs_remove", { marketplace, plugin, action }),

  // --- marketplace PR tracking ("Suivi Marketplace") ---
  trackedMarketplacePrs: (only?: string) =>
    invoke<TrackedPr[]>("track_marketplace_prs", { only: only ?? null }),

  // --- taskbar overlay badge ("actions à traiter") ---
  setTaskbarBadge: (count: number) =>
    invoke<void>("set_taskbar_badge", { count }),

  // --- admin drafts (wizards) ---
  /** Brouillon de la PR qui référence un plugin dans
   *  `.claude-plugin/marketplace.json`. `pluginName` sert de repli : le dépôt du
   *  plugin ne porte pas encore son manifeste tant que la PR de contenu n'est
   *  pas fusionnée, et la copie installée est alors la seule source exacte. */
  adminPrepareAddPlugin: (
    marketplace: string,
    sourceUrl: string,
    bumpLevel?: string,
    versionDescription?: string,
    pluginName?: string
  ) =>
    invoke<AdminDraft>("admin_prepare_add_plugin", {
      marketplace,
      sourceUrl,
      bumpLevel: bumpLevel ?? null,
      versionDescription: versionDescription ?? null,
      pluginName: pluginName ?? null,
    }),
  adminPrepareBumpPlugin: (
    marketplace: string,
    pluginName: string,
    newVersion: string,
    versionDescription?: string
  ) =>
    invoke<AdminDraft>("admin_prepare_bump_plugin", {
      marketplace,
      pluginName,
      newVersion,
      versionDescription: versionDescription ?? null,
    }),
  adminPrepareRemovePlugin: (marketplace: string, pluginName: string) =>
    invoke<AdminDraft>("admin_prepare_remove_plugin", {
      marketplace,
      pluginName,
    }),
  adminPrepareUploadSkill: (args: UploadSkillArgs) =>
    invoke<AdminDraft>("admin_prepare_upload_skill", { args }),
  adminPrepareUploadSkills: (args: BulkUploadArgs) =>
    invoke<AdminDraft>("admin_prepare_upload_skills", { args }),
  adminPrepareDeleteSkill: (
    marketplace: string,
    pluginName: string,
    skillName: string
  ) =>
    invoke<AdminDraft>("admin_prepare_delete_skill", {
      marketplace,
      pluginName,
      skillName,
    }),
  adminSubmitDraft: (draft: AdminDraft) =>
    invoke<UploadResult>("admin_submit_draft", { draft }),
  adminCreateTag: (repo: string, tag: string, marketplace?: string) =>
    invoke<string>("admin_create_tag", { repo, tag, marketplace: marketplace ?? null }),
  adminListUserSkills: () => invoke<LocalSkill[]>("admin_list_user_skills"),
  adminListRemoteSkills: (marketplace: string, pluginName: string) =>
    invoke<RemoteSkillInfo[]>("admin_list_remote_skills", {
      marketplace,
      pluginName,
    }),
  adminSuggestBumps: (version: string) =>
    invoke<BumpSuggestion>("admin_suggest_bumps", { version }),

  // --- app self-update ---
  appCheckUpdate: () => invoke<AppUpdateInfo>("app_check_update"),
  /** One published release by tag — feeds `appApplyUpdate` for a reinstall. */
  appReleaseInfo: (tag: string) => invoke<AppUpdateInfo>("app_release_info", { tag }),
  /** Published releases, newest first — feeds the "Notes de mise à jour" panel. */
  appReleaseNotes: (limit?: number) =>
    invoke<ReleaseNote[]>("app_release_notes", { limit }),
  /** Update already swapped onto disk this session (null when none). */
  appUpdateStaged: () => invoke<StagedUpdate | null>("app_update_staged"),
  /** Release the poller found and nobody has installed yet (null when none). */
  appUpdateAvailable: () => invoke<UpdateEvent | null>("app_update_available"),
  /** Stop offering this version until a newer one appears or the app restarts. */
  appUpdateDismiss: (version: string) =>
    invoke<void>("app_update_dismiss", { version }),
  /** In-place update: swap the new binary in, keep this session running. */
  appApplyUpdate: (info: AppUpdateInfo) =>
    invoke<StagedUpdate>("app_apply_update", { info }),
  /** Relaunch into whatever skillmanager.exe now holds. */
  appRestart: () => invoke<void>("app_restart"),
  /** Leave for good — unlike closing the window, which honours close-to-tray. */
  appQuit: () => invoke<void>("app_quit"),
  /** Fallback for read-only installs: run the NSIS installer silently. */
  appInstallUpdate: (assetUrl: string, assetName: string) =>
    invoke<void>("app_install_update", { assetUrl, assetName }),

  // --- app uninstall ---
  appDetectUninstaller: () => invoke<UninstallInfo>("app_detect_uninstaller"),
  appUninstall: () => invoke<void>("app_uninstall"),

  // --- skill change detection (filesystem watcher) ---
  skillMarkSynced: (folder: string) =>
    invoke<void>("skill_mark_synced", { folder }),
  /** Re-seed the sync map from the watcher's in-memory state. The statuses are
   *  settled by the refresh sweep in Rust, not by this call. */
  skillSyncList: () => invoke<SkillSyncState[]>("skill_sync_list"),
  /** One skill folder against its remote copy, before any PR is prepared.
   *  Only the files whose content differs are downloaded. */
  skillDiff: (args: SkillDiffArgs) => invoke<SkillDiff>("skill_diff", { args }),

  // --- parcours d'ajout unifié (plugin / skill) ---
  /** Matérialise une source (dossier local ou dépôt distant) dans le dossier de
   *  préparation et rend ce qu'on y a trouvé. Rien n'est encore écrit dans
   *  `~/.claude`, et le dossier d'origine n'est jamais modifié. */
  addStageSource: (args: StageSourceArgs) =>
    invoke<AddInspection>("add_stage_source", { args }),
  /** Écrit les métadonnées validées dans la préparation et la pose à
   *  destination. */
  addCommit: (args: AddCommitArgs) => invoke<AddOutcome>("add_commit", { args }),
  /** Abandonne une préparation (dialogue fermé, source remplacée). */
  addDiscard: (stagingDir: string) =>
    invoke<void>("add_discard", { stagingDir }),

  /** Delete a skill folder from disk. Resolves to `true` when the removal is
   *  something to push (a plugin skill the remote still holds), `false` for a
   *  standalone user skill, which has no upstream and is simply gone. */
  deleteSkillLocal: (folder: string) =>
    invoke<boolean>("delete_skill_local", { folder }),

  /** Rescan des seuls skills de `~/.claude/skills/` — pas de forge, pas de
   *  balayage : le nœud « Local » seul, pour l'afficher sans attendre le sweep
   *  qui suit une action locale. */
  scanLocalSkills: () => invoke<Marketplace>("scan_local_skills"),

  // --- duplicate skills ---
  listDuplicateSkills: () =>
    invoke<DuplicateSkill[]>("list_duplicate_skills"),
  archiveUserSkill: (folder: string) =>
    invoke<string>("archive_user_skill", { folder }),
  listArchivedSkills: () =>
    invoke<ArchivedSkill[]>("list_archived_skills"),
  restoreArchivedSkill: (folder: string) =>
    invoke<string>("restore_archived_skill", { folder }),

  // --- usage audit ---
  usageAudit: (from: string, to: string) =>
    invoke<UsageReport>("usage_audit", { from, to }),
  usageExportXlsx: (path: string, from: string, to: string) =>
    invoke<string>("usage_export_xlsx", { path, from, to }),

  // --- token consumption ---
  // `from` / `to` are local days (`YYYY-MM-DD`, "" = unbounded), `project` an
  // exact project label ("" = all).
  tokenUsageStatus: () => invoke<TokenUsageStatus>("token_usage_status"),
  tokenHookInstall: () => invoke<HookStatus>("token_hook_install"),
  /** Runs the hook's script to build or update usage.db; progress arrives on
   *  the `token-usage-progress` event. Resolves to the number of files read. */
  tokenUsageIngest: () => invoke<number>("token_usage_ingest"),
  tokenUsageReport: (from: string, to: string, project: string) =>
    invoke<TokenReport>("token_usage_report", { from, to, project }),
  tokenExportHtml: (path: string, from: string, to: string, project: string) =>
    invoke<string>("token_export_html", { path, from, to, project }),
  tokenExportXlsx: (path: string, from: string, to: string, project: string) =>
    invoke<string>("token_export_xlsx", { path, from, to, project }),
};

// Marketplace name used by the backend to surface standalone user skills.
export const LOCAL_MARKETPLACE_NAME = "Local";

// Re-export types for ergonomic imports.
export type {
  Marketplace,
  MarketplaceConfig,
  PendingPR,
  Plugin,
  PRRecord,
  RefreshResult,
  Settings,
};
