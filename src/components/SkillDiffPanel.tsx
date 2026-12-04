// One skill compared against its remote copy, before any PR exists — what the
// Changes tab shows the moment a skill is clicked, and the Skills tab's
// « Différences » view.
//
// The backend (`skill_diff`) lists the changed files from blob SHAs and
// downloads only those, so opening it is cheap enough to do on every click.
// Lives behind a lazy boundary: the diff viewer is the heaviest dependency the
// app ships, and neither page needs it before something is selected.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCircle2,
  CloudOff,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DiffBody, DiffViewToggle } from "@/components/FileDiff";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type {
  DiffEntry,
  PluginSource,
  SkillDiff,
  SkillSyncStatus,
} from "@/lib/types";

export interface SkillDiffPanelProps {
  marketplace: string;
  pluginSource: PluginSource | null | undefined;
  /** `Skill.relativePath`, e.g. `skills/sf_ba_flow`. */
  relativePath: string;
  /** The watch key: the folder on disk, or where it was for a deleted skill. */
  folder: string;
  status: SkillSyncStatus;
  splitView: boolean;
  onSplitViewChange: (split: boolean) => void;
  /**
   * `true`: the panel fills its parent and the diff scrolls inside it (the
   * Changes tab). `false`: natural height, inside a page that already scrolls
   * (the Skills detail).
   */
  fill?: boolean;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Added and removed line counts, read off the backend's unified diff. */
function countLines(entry: DiffEntry): { plus: number; minus: number } {
  let plus = 0;
  let minus = 0;
  entry.unified.split("\n").forEach((line, i) => {
    // The two header lines (`--- a/…`, `+++ b/…`) are not content.
    if (i < 2 && (line.startsWith("--- ") || line.startsWith("+++ "))) return;
    if (line.startsWith("+")) plus += 1;
    else if (line.startsWith("-")) minus += 1;
  });
  return { plus, minus };
}

function ActionIcon({ action }: { action: string }) {
  if (action === "add")
    return <Plus className="h-3 w-3 shrink-0 text-emerald-500" aria-hidden />;
  if (action === "delete")
    return <Trash className="h-3 w-3 shrink-0 text-destructive" aria-hidden />;
  return <Pencil className="h-3 w-3 shrink-0 text-amber-500" aria-hidden />;
}

function remoteTitle(diff: SkillDiff): string {
  if (!diff.remoteKnown) return "Distant · aucun dépôt";
  const ref = diff.ref || "branche par défaut";
  return diff.commit ? `Distant · ${ref} @ ${diff.commit}` : `Distant · ${ref}`;
}

export function SkillDiffPanel({
  marketplace,
  pluginSource,
  relativePath,
  folder,
  status,
  splitView,
  onSplitViewChange,
  fill = false,
}: SkillDiffPanelProps) {
  const query = useQuery({
    queryKey: ["skill-diff", folder],
    queryFn: () =>
      api.skillDiff({
        marketplace,
        pluginSource: pluginSource ?? null,
        relativePath,
        folder,
      }),
    // Re-read on every open: the local half is whatever is on disk right now,
    // and the remote half is an ETag-cached tree plus blobs fetched by SHA.
    staleTime: 0,
    // An unreachable forge answers at once through the circuit breaker;
    // retrying would only delay the message that says so.
    retry: false,
  });

  const [fileIdx, setFileIdx] = useState(0);
  useEffect(() => setFileIdx(0), [folder]);

  const diff = query.data;
  const files = useMemo(
    () =>
      (diff?.entries ?? []).map((e) => ({ entry: e, ...countLines(e) })),
    [diff]
  );
  const current = files[Math.min(fileIdx, Math.max(files.length - 1, 0))];
  const localTitle =
    status === "deleted" ? "Local · supprimé" : "Local · non publié";

  const toolbar = (
    <div className="flex min-h-10 shrink-0 items-center gap-2 border-b px-3">
      <div
        role="tablist"
        aria-label="Fichiers changés"
        className="flex min-w-0 flex-1 items-stretch gap-0.5 self-stretch overflow-x-auto"
      >
        {files.map((f, i) => {
          const selected = f === current;
          return (
            <button
              key={f.entry.path}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setFileIdx(i)}
              className={cn(
                "flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 font-mono text-xs transition-colors",
                selected
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              <ActionIcon action={f.entry.action} />
              {f.entry.path}
              {f.plus > 0 && (
                <span className="text-emerald-600 dark:text-emerald-400">
                  +{f.plus}
                </span>
              )}
              {f.minus > 0 && (
                <span className="text-red-600 dark:text-red-400">
                  −{f.minus}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <DiffViewToggle splitView={splitView} onChange={onSplitViewChange} />
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="h-7 w-7 shrink-0"
        aria-label="Relire la comparaison"
        title="Relire la comparaison"
        disabled={query.isFetching}
        onClick={() => void query.refetch()}
      >
        <RefreshCw
          className={cn("h-3.5 w-3.5", query.isFetching && "animate-spin")}
        />
      </Button>
    </div>
  );

  let body: ReactNode;
  if (query.isLoading) {
    body = (
      <div className="flex items-center justify-center gap-2 px-4 py-16 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Lecture de la version distante…
      </div>
    );
  } else if (query.error) {
    body = (
      <div className="mx-auto flex max-w-md flex-col items-center gap-2 px-4 py-16 text-center">
        <CloudOff className="h-6 w-6 text-muted-foreground" />
        <span className="text-sm font-medium">
          Version distante injoignable
        </span>
        <p className="break-words text-xs text-muted-foreground">
          {errMsg(query.error)}
        </p>
        <p className="text-xs text-muted-foreground">
          La comparaison lit le dépôt du plugin : vérifiez la connexion (VPN
          pour une forge interne), puis réessayez.
        </p>
        <Button
          size="sm"
          variant="outline"
          className="mt-1 h-8"
          onClick={() => void query.refetch()}
        >
          Réessayer
        </Button>
      </div>
    );
  } else if (diff && files.length === 0) {
    body = (
      <div className="mx-auto flex max-w-md flex-col items-center gap-2 px-4 py-16 text-center">
        <CheckCircle2 className="h-6 w-6 text-emerald-500/70" />
        <span className="text-sm font-medium">Aucune différence</span>
        <p className="text-xs text-muted-foreground">
          Le dossier local est identique au dépôt ({remoteTitle(diff)}). Le
          statut se mettra à jour au prochain rafraîchissement.
        </p>
      </div>
    );
  } else if (diff && current) {
    const e = current.entry;
    body =
      e.oldContent === null && e.newContent === null ? (
        <div className="flex items-center gap-2 px-4 py-6 text-xs text-muted-foreground">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          Pas de diff en ligne : fichier binaire ou trop volumineux.
        </div>
      ) : (
        <DiffBody
          // Remount per file: the viewer keeps its fold state otherwise.
          key={e.path}
          oldValue={e.oldContent ?? ""}
          newValue={e.newContent ?? ""}
          splitView={splitView}
          leftTitle={remoteTitle(diff)}
          rightTitle={localTitle}
        />
      );
  } else {
    body = null;
  }

  const unchanged =
    diff && diff.unchanged > 0 ? (
      <div className="shrink-0 border-t px-3 py-1.5 text-xs text-muted-foreground">
        {diff.unchanged} fichier{diff.unchanged > 1 ? "s" : ""} inchangé
        {diff.unchanged > 1 ? "s" : ""}
      </div>
    ) : null;

  if (fill) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {toolbar}
        <div className="min-h-0 flex-1 overflow-auto">{body}</div>
        {unchanged}
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-md border">
      {toolbar}
      <div className="max-h-[70vh] overflow-auto">{body}</div>
      {unchanged}
    </div>
  );
}

export default SkillDiffPanel;
