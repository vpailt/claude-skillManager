// Changements — everything the sync watcher found waiting to be published.
//
// Replaces the old bulk-push modal. Three things it does that the modal did not:
// deletions travel in the same PR as the edits of their plugin, each group gets
// its own bump level and release notes, and publishing reports group by group so
// a failure half-way never hides the PRs that did open.
//
// Two regions: the list on the left (what to publish, how), the viewer on the
// right. Clicking a skill shows its diff against the remote at once — the diff
// no longer waits for "Préparer", which only builds the PR (branch, versions,
// body) and adds its preview as a second view.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  ExternalLink,
  FilePlus2,
  GitBranch,
  Loader2,
  Lock,
  Package,
  Pencil,
  Trash,
  UploadCloud,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollFade } from "@/components/ScrollFade";
import { Textarea } from "@/components/ui/textarea";
import { DiffViewToggle, FileDiff } from "@/components/FileDiff";
import { ResizableSplit } from "@/components/ResizableSplit";
import { SkillDiffPanel } from "@/components/SkillDiffPanel";
import { useBulkRunner, type BulkOp } from "@/hooks/useBulkRunner";
import { useProgress } from "@/stores/progress";
import { api } from "@/lib/api";
import { PAGE_HEADER, PAGE_FOOTER } from "@/lib/headerStyles";
import {
  usePendingChanges,
  type ChangeGroup,
  type ChangeItem,
} from "@/lib/changes";
import { cn, openExternal } from "@/lib/utils";
import { useSkillSync } from "@/stores/skillSync";
import { useNotifications } from "@/stores/notifications";
import type { AdminDraft, BumpLevel, SkillSyncStatus, UploadResult } from "@/lib/types";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const STATUS_META: Partial<
  Record<SkillSyncStatus, { label: string; className: string; Icon: typeof Pencil }>
> = {
  modified: {
    label: "modifié",
    className: "text-amber-600 dark:text-amber-400",
    Icon: Pencil,
  },
  new: {
    label: "nouveau",
    className: "text-emerald-600 dark:text-emerald-400",
    Icon: FilePlus2,
  },
  deleted: {
    label: "supprimé",
    className: "text-destructive",
    Icon: Trash,
  },
};

/** Per-group PR settings, edited before preparing. */
interface GroupSettings {
  bumpLevel: BumpLevel;
  notes: string;
  /** URL du dépôt du plugin — demandée seulement pour un plugin neuf, que le
   *  registre de sa marketplace ne connaît pas encore. L'app ne crée pas de
   *  dépôt sur la forge : l'utilisateur le crée et colle son URL ici. */
  repoUrl: string;
  /** Ouvrir la PR qui référence le plugin dans la marketplace. Une case à part
   *  des skills : l'enregistrement est un changement à lui seul, et un plugin
   *  neuf sans aucun skill n'a que celui-là à publier. */
  registerPlugin: boolean;
}

const DEFAULT_SETTINGS: GroupSettings = {
  bumpLevel: "patch",
  notes: "",
  repoUrl: "",
  registerPlugin: true,
};

/** The plugin version a bump would produce — an estimate for display: the
 *  draft bumps the manifest it reads upstream at preparation time. */
function bumpVersion(version: string, level: BumpLevel): string | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return null;
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (level === "major") return `${major + 1}.0.0`;
  if (level === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

/** The plugin's current version as the forge knows it, falling back to the
 *  installed copy's for a plugin no registry lists yet. */
function currentVersion(g: ChangeGroup): string | null {
  return g.plugin.latestVersion ?? g.plugin.installedVersion ?? null;
}

async function openInVsCode(folder: string) {
  try {
    await api.openInVsCode(folder);
  } catch (e) {
    useNotifications.getState().push({
      kind: "error",
      title: "Échec de l'ouverture dans VS Code",
      body: errMsg(e),
    });
  }
}

type RightView = "skill" | "pr";

export function ChangesPage() {
  const location = useLocation();
  const groups = usePendingChanges();
  const setSyncOne = useSkillSync((s) => s.setOne);
  const notify = useNotifications((s) => s.push);

  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [settings, setSettings] = useState<Record<string, GroupSettings>>({});
  const [drafts, setDrafts] = useState<Record<string, AdminDraft>>({});
  // Les PR d'enregistrement, une par groupe dont le plugin est neuf. Deux PR
  // distinctes et non une seule : le contenu va sur le dépôt du plugin, la
  // fiche de registre sur celui de la marketplace — deux dépôts, donc deux
  // demandes de fusion, qu'aucune API ne sait réunir.
  const [registryDrafts, setRegistryDrafts] = useState<
    Record<string, AdminDraft>
  >({});
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [splitView, setSplitView] = useState(true);
  // The skill shown on the right, keyed on its watch folder like the ticks.
  // `null` means "the first one" — resolved below against the live list, so a
  // group that leaves after publishing never leaves the viewer pointing at it.
  const [selected, setSelected] = useState<string | null>(null);
  const [rightView, setRightView] = useState<RightView>("skill");
  // The group whose prepared PR the "Aperçu de la PR" view shows.
  const [prGroup, setPrGroup] = useState<string | null>(null);

  const publisher = useBulkRunner<UploadResult>({
    invalidate: [["refresh"], ["pending-prs"], ["pr-history"]],
    summaryTitle: "Publication",
    notify: true,
    taskKind: "publish",
  });

  // Every skill in display order: what ↑/↓ walks and what the selection
  // falls back on.
  const allItems = useMemo(
    () => groups.flatMap((g) => g.items.map((i) => ({ g, i }))),
    [groups]
  );
  const current =
    allItems.find((x) => x.i.folder === selected) ?? allItems[0] ?? null;
  const currentIdx = current ? allItems.indexOf(current) : -1;

  // A single skill pushed from the Skills tab: scroll to it and mark it out.
  const focusFolder =
    (location.state as { focus?: string } | null)?.focus ?? null;
  const focusRef = useRef<HTMLDivElement | null>(null);
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    if (!focusFolder || scrolledFor.current === location.key) return;
    if (!focusRef.current) return;
    scrolledFor.current = location.key;
    focusRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusFolder, location.key, groups]);

  // Seed the tick marks once per navigation: everything publishable, or just
  // what the Skills tab handed over when the user arrived through "Publier".
  // Once per navigation and not on every `groups` change, otherwise a
  // background refresh would silently re-tick what the user just unticked.
  // The viewer opens on the skill handed over, for the same reason.
  const seededFor = useRef<string | null>(null);
  useEffect(() => {
    if (seededFor.current === location.key) return;
    // The store may still be empty on first mount; seed when data lands.
    if (groups.length === 0) return;
    seededFor.current = location.key;
    const requested = (location.state as { folders?: string[] } | null)?.folders;
    const publishable = groups
      .filter((g) => g.editable)
      .flatMap((g) => g.items.map((i) => i.folder));
    const wanted = requested?.length ? new Set(requested) : null;
    setTicked(
      new Set(wanted ? publishable.filter((f) => wanted.has(f)) : publishable)
    );
    setSelected(focusFolder ?? requested?.[0] ?? null);
    setRightView("skill");
  }, [groups, location.key, location.state, focusFolder]);

  const settingsFor = (key: string) => settings[key] ?? DEFAULT_SETTINGS;
  const patchSettings = (key: string, patch: Partial<GroupSettings>) =>
    setSettings((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? DEFAULT_SETTINGS), ...patch },
    }));

  const toggleItem = (folder: string) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(folder)) next.delete(folder);
      else next.add(folder);
      return next;
    });

  const toggleGroup = (g: ChangeGroup) => {
    const all = g.items.every((i) => ticked.has(i.folder));
    setTicked((prev) => {
      const next = new Set(prev);
      for (const i of g.items) {
        if (all) next.delete(i.folder);
        else next.add(i.folder);
      }
      return next;
    });
  };

  const selectItem = (i: ChangeItem) => {
    setSelected(i.folder);
    setRightView("skill");
  };
  const step = (delta: number) => {
    if (allItems.length === 0 || currentIdx < 0) return;
    const next = allItems[(currentIdx + delta + allItems.length) % allItems.length];
    selectItem(next.i);
  };

  // Un groupe compte comme sélectionné dès qu'il a quelque chose à publier :
  // des skills cochés, ou l'enregistrement du plugin — qui se coche séparément.
  const selectedGroups = useMemo(
    () =>
      groups.filter(
        (g) =>
          g.editable &&
          (g.items.some((i) => ticked.has(i.folder)) ||
            (g.needsRegistry &&
              (settings[g.key] ?? DEFAULT_SETTINGS).registerPlugin))
      ),
    [groups, ticked, settings]
  );

  const tickedCount = useMemo(
    () =>
      groups.reduce(
        (n, g) => n + g.items.filter((i) => ticked.has(i.folder)).length,
        0
      ),
    [groups, ticked]
  );

  // Every group must carry release notes: they land in the PR body, and an
  // empty one makes the merged change unreadable a month later.
  const missingNotes = selectedGroups.filter(
    (g) => !settingsFor(g.key).notes.trim()
  );

  // Un plugin neuf ne peut pas être préparé sans le dépôt où pousser son
  // contenu : le dire avant de lancer la préparation, pas au milieu.
  const missingRepo = selectedGroups.filter(
    (g) => g.needsRegistry && !settingsFor(g.key).repoUrl.trim()
  );

  const ready =
    Object.keys(drafts).length > 0 || Object.keys(registryDrafts).length > 0;

  const prepare = async () => {
    setPreparing(true);
    setPrepareError(null);
    // Preparing reads the plugin's whole remote tree once per group and diffs
    // every ticked skill against it — seconds per group over a VPN-gated Gitea,
    // with nothing on screen but a disabled button until now.
    const progress = useProgress.getState();
    const taskId = progress.begin({
      kind: "publish",
      label: "Préparation des PR",
      detail: `0/${selectedGroups.length}`,
      pct: 0,
    });
    try {
      const built: Record<string, AdminDraft> = {};
      const builtRegistry: Record<string, AdminDraft> = {};
      for (const g of selectedGroups) {
        useProgress.getState().update(taskId, {
          detail: `${Object.keys(built).length + 1}/${selectedGroups.length} · ${g.plugin.name}`,
          pct: Math.round(
            (Object.keys(built).length / selectedGroups.length) * 100
          ),
        });
        const chosen = g.items.filter((i) => ticked.has(i.folder));
        const cfg = settingsFor(g.key);
        // Un plugin neuf n'est dans aucun registre, donc son dépôt ne peut pas
        // en être déduit : sans ce `pluginRepo`, la préparation retomberait sur
        // la branche « monorepo » et pousserait les skills dans le dépôt de la
        // marketplace.
        let pluginRepo = "";
        if (g.needsRegistry) {
          const guess = await api.guessForgeForUrl(cfg.repoUrl.trim());
          if (!guess.repo) {
            throw new Error(
              `${g.plugin.name} : indiquez l'URL du dépôt du plugin.`
            );
          }
          if (!guess.known) {
            throw new Error(
              `${g.plugin.name} : hôte inconnu (${guess.host}). Enregistrez ` +
                `cette instance Gitea dans Paramètres → Connexions, ou utilisez ` +
                `une URL github.com.`
            );
          }
          pluginRepo = guess.repo;
        }
        // Un lot vide est refusé par le brouillon — et à raison : son seul
        // contenu serait un bump de manifeste. Un plugin neuf dont rien n'est
        // coché n'a donc que sa PR de registre à ouvrir.
        if (chosen.length > 0) {
          built[g.key] = await api.adminPrepareUploadSkills({
            marketplace: g.marketplace.name,
            pluginName: g.plugin.name,
            items: chosen
              .filter((i) => i.status !== "deleted")
              .map((i) => ({
                localFolder: i.folder,
                targetName: i.targetName,
              })),
            removals: chosen
              .filter((i) => i.status === "deleted")
              .map((i) => i.targetName),
            bumpLevel: cfg.bumpLevel,
            versionDescription: cfg.notes.trim(),
            pluginRepo,
          });
        }
        if (g.needsRegistry && cfg.registerPlugin) {
          builtRegistry[g.key] = await api.adminPrepareAddPlugin(
            g.marketplace.name,
            cfg.repoUrl.trim(),
            cfg.bumpLevel,
            cfg.notes.trim(),
            g.plugin.name
          );
        }
      }
      setDrafts(built);
      setRegistryDrafts(builtRegistry);
      // Open on the PR of the skill being looked at, when it has one. A batch
      // of registry PRs alone has no content diff to preview.
      const here = current?.g.key;
      const firstPr =
        here && built[here] ? here : Object.keys(built)[0] ?? null;
      setPrGroup(firstPr);
      if (firstPr) setRightView("pr");
    } catch (e) {
      setPrepareError(errMsg(e));
    } finally {
      useProgress.getState().end(taskId);
      setPreparing(false);
    }
  };

  const discardDrafts = () => {
    // Both kinds: `ready` reads either, and keeping the registry drafts alone
    // left the page in its "prepared" state with nothing left to publish.
    setDrafts({});
    setRegistryDrafts({});
    setRightView("skill");
  };

  const publish = () => {
    const ops: BulkOp<UploadResult>[] = selectedGroups
      .filter((g) => drafts[g.key] || registryDrafts[g.key])
      .map((g) => ({
        id: g.key,
        label: `${g.plugin.name} · ${g.marketplace.name}`,
        run: async () => {
          const content = drafts[g.key];
          const res = content
            ? await api.adminSubmitDraft(content)
            : await api.adminSubmitDraft(registryDrafts[g.key]);
          // The PR is open: what is on disk now matches what was pushed, so
          // stop nudging. A deleted skill has no folder left — the backend
          // drops its reference instead of marking it.
          for (const i of g.items) {
            if (!ticked.has(i.folder)) continue;
            await api.skillMarkSynced(i.folder).catch(() => {});
            setSyncOne(i.folder, "synced");
          }
          // La PR d'enregistrement suit celle du contenu : elle ne référence
          // que la branche par défaut du dépôt du plugin, jamais un commit de
          // la PR de contenu, donc elle ne dépend pas de sa fusion. Elle est
          // soumise après pour que l'échec le plus probable — un dépôt de
          // plugin qu'on ne peut pas écrire — arrive avant qu'une entrée de
          // registre n'annonce un plugin dont rien n'a été poussé.
          // Déjà soumise à l'instant si le groupe n'avait qu'elle.
          const registry = content ? registryDrafts[g.key] : undefined;
          if (registry) {
            const reg = await api.adminSubmitDraft(registry);
            notify({
              kind: "success",
              title: "Plugin référencé dans la marketplace",
              body: `${g.plugin.name} · ${g.marketplace.name}`,
              onClick: () => openExternal(reg.prUrl),
            });
          }
          return res;
        },
      }));
    // The runner already invalidates the refresh once the batch is done.
    void publisher.run(ops).then(() => {
      setDrafts({});
      setRegistryDrafts({});
      setRightView("skill");
    });
  };

  const prDraft = prGroup ? drafts[prGroup] : undefined;
  const prGroupInfo = groups.find((g) => g.key === prGroup);
  const showingPr = rightView === "pr" && !!prDraft;

  // ---------- Left: what to publish, and how ----------

  const list = (
    <ScrollFade className="flex-1" wraps>
      <ScrollArea className="h-full">
        <div className="space-y-4 p-4">
          {groups.map((g) => {
            const cfg = settingsFor(g.key);
            const groupTicked = g.items.filter((i) =>
              ticked.has(i.folder)
            ).length;
            const draft = drafts[g.key];
            const version = currentVersion(g);
            const nextVersion = version ? bumpVersion(version, cfg.bumpLevel) : null;
            return (
              <div key={g.key} className="overflow-hidden rounded-md border">
                <div className="flex items-center gap-2 border-b bg-muted/30 px-3 py-2">
                  {g.editable && g.items.length > 0 ? (
                    <Checkbox
                      checked={groupTicked === g.items.length}
                      indeterminate={
                        groupTicked > 0 && groupTicked < g.items.length
                      }
                      // Drafts are built from the ticks: freeze them once
                      // prepared, or the PR would not match the preview.
                      disabled={ready}
                      aria-label={`Tout cocher pour ${g.plugin.name}`}
                      onChange={() => toggleGroup(g)}
                    />
                  ) : g.editable ? (
                    // Rien à cocher ici : le groupe n'a aucun skill, et ce qu'il
                    // reste à publier se coche dans le bandeau ci-dessous. Un
                    // cadenas dirait « pas de droit de push », ce qui est faux.
                    <span className="w-4 shrink-0" aria-hidden />
                  ) : (
                    <Lock
                      className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  )}
                  <Package className="h-4 w-4 shrink-0 text-amber-400/80" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {g.plugin.name}
                    <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                      · {g.marketplace.name}
                    </span>
                  </span>
                  {g.items.length > 0 && (
                    <Badge variant="outline" className="shrink-0 text-xs">
                      {g.items.length} changement{g.items.length > 1 ? "s" : ""}
                    </Badge>
                  )}
                  {/* L'aperçu montre la PR du contenu ; la PR de registre porte
                      sur un autre dépôt et n'y apparaît pas. */}
                  {registryDrafts[g.key] && (
                    <Badge
                      variant="outline"
                      className="shrink-0 border-emerald-500/40 text-xs text-emerald-700 dark:text-emerald-300"
                    >
                      + PR de registre
                    </Badge>
                  )}
                </div>

                {!g.editable && (
                  <p className="border-b bg-muted/10 px-3 py-1.5 text-xs text-muted-foreground">
                    {g.marketplace.sourceRepo
                      ? "Pas de droit de push sur ce dépôt : aucune PR ne peut être ouverte d'ici, mais le diff reste consultable."
                      : "Aucun dépôt source connu pour ce marketplace."}
                  </p>
                )}

                {/* Plugin neuf : deux PR, et l'app ne sait pas encore sur quel
                    dépôt pousser son contenu — elle ne crée pas de dépôt sur la
                    forge, l'utilisateur le crée et colle son URL ici. */}
                {g.editable && g.needsRegistry && (
                  <div className="space-y-1.5 border-b border-emerald-500/30 bg-emerald-500/5 px-3 py-2">
                    <label className="flex items-start gap-2 text-xs text-emerald-700 dark:text-emerald-300">
                      <Checkbox
                        className="mt-0.5"
                        checked={cfg.registerPlugin}
                        disabled={ready}
                        aria-label={`Référencer ${g.plugin.name} dans ${g.marketplace.name}`}
                        onChange={() =>
                          patchSettings(g.key, {
                            registerPlugin: !cfg.registerPlugin,
                          })
                        }
                      />
                      <span>
                        Référencer <strong>{g.plugin.name}</strong> dans{" "}
                        <strong>{g.marketplace.name}</strong> — il n'y est pas
                        encore. C'est une PR à part, sur le dépôt de la
                        marketplace (<code>.claude-plugin/marketplace.json</code>),
                        celle du contenu allant sur le dépôt du plugin.
                      </span>
                    </label>
                    <label className="block text-xs text-muted-foreground">
                      URL du dépôt du plugin
                    </label>
                    <input
                      className="h-8 w-full rounded-md border bg-background px-2 text-sm"
                      placeholder="https://github.com/owner/mon-plugin"
                      value={cfg.repoUrl}
                      disabled={ready}
                      onChange={(e) =>
                        patchSettings(g.key, { repoUrl: e.target.value })
                      }
                    />
                  </div>
                )}

                <div className="divide-y">
                  {g.items.length === 0 && (
                    <p className="px-3 py-2 text-xs text-muted-foreground">
                      Aucun skill à publier — seul l'enregistrement du plugin
                      dans la marketplace reste à faire.
                    </p>
                  )}
                  {g.items.map((i) => {
                    const meta = STATUS_META[i.status];
                    const Icon = meta?.Icon ?? Pencil;
                    const shown =
                      !showingPr && current?.i.folder === i.folder;
                    return (
                      <div
                        key={i.folder}
                        ref={i.folder === focusFolder ? focusRef : undefined}
                        // The highlight marks the skill shown on the right;
                        // the checkbox alone says whether it is in the PR.
                        className={cn(
                          "flex items-center border-l-2 text-sm transition-colors",
                          shown
                            ? "border-l-primary bg-primary/10"
                            : "border-l-transparent hover:bg-accent/40"
                        )}
                      >
                        <div className="flex shrink-0 items-center py-2 pl-3 pr-1">
                          <Checkbox
                            checked={ticked.has(i.folder)}
                            disabled={!g.editable || ready}
                            aria-label={`Publier ${i.skillName}`}
                            onChange={() => toggleItem(i.folder)}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => selectItem(i)}
                          aria-pressed={shown}
                          title="Afficher les différences avec le dépôt"
                          className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-2 pr-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <span
                            className={cn(
                              "inline-flex w-20 shrink-0 items-center gap-1 text-xs",
                              meta?.className
                            )}
                          >
                            <Icon className="h-3 w-3 shrink-0" />
                            {meta?.label ?? i.status}
                          </span>
                          <span
                            className="min-w-0 flex-1 truncate font-medium"
                            title={i.folder}
                          >
                            {i.skillName}
                          </span>
                          {/* Read-only: the repo path is the local folder name.
                              Renaming here would create a second copy upstream
                              instead of updating the existing skill. */}
                          <code
                            className="hidden shrink-0 text-xs text-muted-foreground xl:inline"
                            title="Chemin dans le dépôt"
                          >
                            skills/{i.targetName}
                          </code>
                        </button>
                      </div>
                    );
                  })}
                </div>

                {g.editable && groupTicked > 0 && (
                  <div className="flex flex-wrap items-start gap-3 border-t px-3 py-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="mr-1 text-xs text-muted-foreground">
                        Version
                      </span>
                      {(["patch", "minor", "major"] as const).map((lvl) => (
                        <Button
                          key={lvl}
                          type="button"
                          size="sm"
                          variant={cfg.bumpLevel === lvl ? "default" : "outline"}
                          className="h-7 px-3 text-xs"
                          disabled={ready}
                          onClick={() => patchSettings(g.key, { bumpLevel: lvl })}
                        >
                          {lvl}
                        </Button>
                      ))}
                      {version && nextVersion && (
                        <span
                          className="ml-2 font-mono text-xs text-muted-foreground"
                          title="Version du plugin après la PR (estimée d'après la version connue)"
                        >
                          {version} → {nextVersion}
                        </span>
                      )}
                    </div>
                    <Textarea
                      placeholder="Notes de version — apparaîtront dans la PR (obligatoire)"
                      value={cfg.notes}
                      onChange={(e) =>
                        patchSettings(g.key, { notes: e.target.value })
                      }
                      rows={2}
                      disabled={ready}
                      className="min-w-[16rem] flex-1 text-xs"
                    />
                  </div>
                )}

                {draft && (
                  <div className="border-t bg-muted/20">
                    <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
                      <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {draft.prTitle}
                      </span>
                      <Badge variant="outline">
                        {draft.changes.length} fichier(s)
                      </Badge>
                      {draft.deletions.length > 0 && (
                        <Badge variant="outline">
                          {draft.deletions.length} suppression(s)
                        </Badge>
                      )}
                      <Button
                        size="sm"
                        variant={
                          showingPr && prGroup === g.key ? "secondary" : "ghost"
                        }
                        className="h-6 shrink-0 px-2 text-xs"
                        onClick={() => {
                          setPrGroup(g.key);
                          setRightView("pr");
                        }}
                      >
                        Aperçu de la PR
                      </Button>
                    </div>

                    {draft.problems.length > 0 && (
                      <div className="mx-3 mb-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-xs text-amber-600">
                        <div className="flex items-center gap-1 font-medium">
                          <AlertCircle className="h-3.5 w-3.5" />
                          Problèmes de validation
                        </div>
                        <ul className="ml-4 list-disc">
                          {draft.problems.map((p, idx) => (
                            <li key={idx}>{p}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {draft.conflicts.length > 0 && (
                      <div className="mx-3 mb-2 space-y-1 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                        <div className="flex items-center gap-1 font-medium">
                          <AlertCircle className="h-3.5 w-3.5" />
                          PR ouvertes touchant les mêmes fichiers
                        </div>
                        <ul className="space-y-0.5">
                          {draft.conflicts.map((c) => (
                            <li key={c.prNumber} className="flex items-center gap-1">
                              <Badge variant="outline">#{c.prNumber}</Badge>
                              <span className="min-w-0 flex-1 truncate">
                                {c.title}
                              </span>
                              <button
                                type="button"
                                aria-label={`Ouvrir la PR #${c.prNumber}`}
                                onClick={() => openExternal(c.url)}
                              >
                                <ExternalLink className="h-3 w-3" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </ScrollArea>
    </ScrollFade>
  );

  // ---------- Right: the skill's diff, or the prepared PR ----------

  const viewTabs = (
    <div
      role="tablist"
      aria-label="Vue"
      className="flex shrink-0 items-end gap-1 border-b px-4"
    >
      {(
        [
          ["skill", "Différences du skill", !!current, !showingPr],
          ["pr", "Aperçu de la PR", !!prDraft, showingPr],
        ] as const
      ).map(([view, label, enabled, active]) => (
        <button
          key={view}
          type="button"
          role="tab"
          aria-selected={active}
          disabled={!enabled}
          onClick={() => setRightView(view)}
          className={cn(
            "border-b-2 px-2.5 py-2 text-xs font-medium transition-colors disabled:cursor-default disabled:opacity-40",
            active
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );

  let viewer: ReactNode = (
    // Only registry-only groups left: a plugin with no skill to compare.
    <div className="px-4 py-16 text-center text-xs text-muted-foreground">
      Aucun skill à comparer : seul l'enregistrement du plugin dans sa
      marketplace reste à publier.
    </div>
  );
  if (showingPr && prDraft) {
    viewer = (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2 text-xs">
          <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{prDraft.prTitle}</div>
            <div className="truncate text-muted-foreground">
              <code>{prDraft.targetRepo}</code> → <code>{prDraft.branchName}</code>{" "}
              sur <code>{prDraft.baseBranch}</code>
              {prGroupInfo && ` · ${prGroupInfo.plugin.name}`}
            </div>
          </div>
          <DiffViewToggle splitView={splitView} onChange={setSplitView} />
        </div>
        <ScrollFade className="flex-1">
          <div className="space-y-2 p-4">
            {prDraft.entries.map((e, idx) => (
              <FileDiff
                key={`${e.path}-${idx}`}
                entry={e}
                splitView={splitView}
                defaultOpen={prDraft.entries.length <= 3}
              />
            ))}
            <div>
              <div className="mb-1 text-xs font-medium">Corps de la PR</div>
              <pre className="whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">
                {prDraft.prBody}
              </pre>
            </div>
          </div>
        </ScrollFade>
      </div>
    );
  } else if (current) {
    const { g, i } = current;
    const meta = STATUS_META[i.status];
    const version = currentVersion(g);
    const nextVersion = version
      ? bumpVersion(version, settingsFor(g.key).bumpLevel)
      : null;
    viewer = (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b px-4 py-1.5">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-semibold">{i.skillName}</span>
              {meta && (
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 text-xs",
                    meta.className
                  )}
                >
                  <meta.Icon className="h-3 w-3" />
                  {meta.label}
                </span>
              )}
            </div>
            <div className="truncate font-mono text-xs text-muted-foreground">
              {g.plugin.name} / {i.relativePath}
            </div>
          </div>
          {i.status !== "deleted" && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1.5 px-2.5 text-xs"
              title="Ouvrir le dossier du skill dans VS Code"
              onClick={() => void openInVsCode(i.folder)}
            >
              <Code2 className="h-3.5 w-3.5" />
              VS Code
            </Button>
          )}
          <div className="flex items-center gap-0.5">
            <Button
              size="icon"
              variant="outline"
              className="h-7 w-7"
              aria-label="Compétence précédente"
              disabled={allItems.length < 2}
              onClick={() => step(-1)}
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </Button>
            <span className="min-w-[3rem] text-center text-xs tabular-nums text-muted-foreground">
              {currentIdx + 1} / {allItems.length}
            </span>
            <Button
              size="icon"
              variant="outline"
              className="h-7 w-7"
              aria-label="Compétence suivante"
              disabled={allItems.length < 2}
              onClick={() => step(1)}
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
        <SkillDiffPanel
          marketplace={g.marketplace.name}
          pluginSource={g.needsRegistry ? null : g.plugin.source}
          relativePath={i.relativePath}
          folder={i.folder}
          status={i.status}
          splitView={splitView}
          onSplitViewChange={setSplitView}
          fill
        />
        <div className="flex shrink-0 items-start gap-2 border-t bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
          <GitBranch className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {!g.editable
              ? `Lecture seule : pas de droit de push sur ${g.marketplace.name}, aucune PR ne peut être ouverte d'ici.`
              : g.needsRegistry
              ? `Plugin pas encore référencé dans ${g.marketplace.name} : tout son contenu est nouveau, et la préparation ouvrira aussi la PR de registre.`
              : `Le diff porte sur le contenu du skill. La préparation y ajoutera la version du skill et la montée de version du manifeste${
                  version && nextVersion
                    ? ` : ${g.plugin.name} ${version} → ${nextVersion}`
                    : ""
                }.`}
          </span>
        </div>
      </div>
    );
  }

  const right = (
    <div className="flex h-full min-h-0 flex-col">
      {viewTabs}
      {viewer}
    </div>
  );

  return (
    <div className="panel flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
      <div className={PAGE_HEADER}>
        <UploadCloud className="h-4 w-4 shrink-0 text-muted-foreground" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          Changements en attente
        </h2>
        {tickedCount > 0 && (
          <Badge variant="outline" className="shrink-0">
            {tickedCount} coché{tickedCount > 1 ? "s" : ""}
          </Badge>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        {groups.length === 0 ? (
          <div className="flex flex-1 flex-col items-center gap-2 px-4 py-16 text-center text-sm text-muted-foreground">
            <CheckCircle2 className="h-6 w-6 text-emerald-500/60" />
            <span>Aucun changement en attente.</span>
            <span className="text-xs">
              Modifiez, ajoutez ou supprimez une compétence d'un plugin
              installé et elle apparaîtra ici.
            </span>
          </div>
        ) : (
          <ResizableSplit
            storageId="changes"
            defaultLeftSize={40}
            minLeftSize={26}
            maxLeftSize={60}
            minRightSize={35}
            left={list}
            right={right}
          />
        )}
      </div>

      <div className={cn(PAGE_FOOTER, "bg-card")}>
        {prepareError && (
          <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <pre className="min-w-0 whitespace-pre-wrap">{prepareError}</pre>
          </div>
        )}

        {/* Outcome of the last run. It lives here, not on the group cards: a
            published group leaves the list (its skills are synced again), and
            the PR link has to survive that. */}
        {publisher.results.length > 0 && (
          <div className="space-y-1 rounded-md border p-2">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 text-xs font-medium">
                Publication — {publisher.results.filter((r) => r.ok).length}/
                {publisher.results.length}
              </span>
              {!publisher.running && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-5 px-1 text-xs"
                  onClick={publisher.reset}
                >
                  Fermer
                </Button>
              )}
            </div>
            <ul className="max-h-32 space-y-0.5 overflow-auto text-xs">
              {publisher.results.map((r) => (
                <li
                  key={r.id}
                  className={`flex items-center gap-1.5 ${
                    r.ok
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-destructive"
                  }`}
                >
                  {r.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={r.ok ? r.label : r.error}
                  >
                    {r.label}
                    {r.ok ? ` — PR #${r.value?.prNumber}` : ` — ${r.error}`}
                  </span>
                  {r.ok && r.value && (
                    <button
                      type="button"
                      onClick={() => openExternal(r.value!.prUrl)}
                      title="Ouvrir la PR"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex items-center gap-2">
          {missingNotes.length > 0 && !ready && (
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">
              Notes de version manquantes pour {missingNotes.length} groupe
              {missingNotes.length > 1 ? "s" : ""}.
            </p>
          )}
          {missingNotes.length === 0 && missingRepo.length > 0 && !ready && (
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">
              URL du dépôt manquante pour {missingRepo.length} plugin
              {missingRepo.length > 1 ? "s" : ""} neuf
              {missingRepo.length > 1 ? "s" : ""}.
            </p>
          )}
          {publisher.running ? (
            <>
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-xs">
                {publisher.done}/{publisher.total}
                {publisher.current ? ` · ${publisher.current}` : ""}
              </span>
              <Button
                size="sm"
                variant="outline"
                className="h-8 shrink-0 px-3 text-xs"
                onClick={publisher.cancel}
              >
                Annuler
              </Button>
            </>
          ) : ready ? (
            <>
              <span className="min-w-0 flex-1" />
              <Button
                size="sm"
                variant="outline"
                className="h-8 shrink-0 px-3 text-xs"
                onClick={discardDrafts}
              >
                Retour
              </Button>
              <Button
                size="sm"
                className="h-8 shrink-0 px-3 text-xs"
                onClick={publish}
              >
                <UploadCloud className="mr-1 h-3.5 w-3.5" />
                Publier {Object.keys(drafts).length} PR
              </Button>
            </>
          ) : (
            <>
              <span className="min-w-0 flex-1" />
              <Button
                size="sm"
                className="h-8 shrink-0 px-3 text-xs"
                disabled={
                  selectedGroups.length === 0 ||
                  missingNotes.length > 0 ||
                  missingRepo.length > 0 ||
                  preparing
                }
                onClick={prepare}
              >
                {preparing && (
                  <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                )}
                Préparer {selectedGroups.length} PR
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
