//! What one skill folder would change upstream — read before any PR exists.
//!
//! The Changes tab used to show a diff only once "Préparer" had built a draft,
//! which reads the plugin's whole remote tree and every ticked skill. Clicking
//! a skill now answers on its own, and cheaply, because the *list* of changed
//! files costs no download: both sides are `(relative path, git blob SHA)`
//! listings. The local one is [`skill_watch::content_entries`] — the very
//! listing that raised the badge, so the diff and the badge cannot disagree on
//! which files differ. The remote one comes from the plugin repo's recursive
//! tree, which [`GitHubClient::list_tree`] already serves from its ETag cache.
//! Only the files whose SHAs differ are fetched, by blob SHA.
//!
//! Read-only: nothing here writes to the forge or to disk.

use crate::admin_drafts::{self, DiffEntry};
use crate::error::Result;
use crate::github_client::{GitHubClient, TreeEntry};
use crate::models::PluginSource;
use crate::skill_watch;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Mutex;

/// Past this size a file is listed but not rendered: a diff viewer chokes long
/// before a skill would legitimately ship such a file, and it is almost always
/// an asset rather than prose.
const MAX_TEXT_BYTES: usize = 512 * 1024;

/// Blob cache cap, in entries. A blob SHA names immutable content, so the cache
/// can never serve a stale file — the cap only bounds memory, and clicking back
/// and forth between skills is what it is for.
const BLOB_CACHE_MAX: usize = 256;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillDiffArgs {
    pub marketplace: String,
    /// The plugin's source, as the refresh resolved it. `None` (or an empty
    /// repo) for a plugin no registry references yet: there is then no remote
    /// to compare against, and every local file is an addition.
    #[serde(default)]
    pub plugin_source: Option<PluginSource>,
    /// The skill's path under the plugin root — `Skill::relative_path`, e.g.
    /// `skills/sf_ba_flow`. The remote side lives at the same path under the
    /// source's own `path`.
    pub relative_path: String,
    /// The local skill folder. Empty, or no longer on disk, for a skill deleted
    /// locally: every remote file is then a removal.
    #[serde(default)]
    pub folder: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillDiff {
    /// Whether a remote copy was actually read. `false` only when the plugin
    /// has no source to read — a failed read is an error, never an empty side.
    pub remote_known: bool,
    pub repo: String,
    /// The ref compared against, as the source names it (empty = the repo's
    /// default branch).
    pub r#ref: String,
    /// Abbreviated commit the ref pointed at when the tree was read.
    pub commit: String,
    pub entries: Vec<DiffEntry>,
    /// Files identical on both sides — shown as a count, not as entries.
    pub unchanged: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Add,
    Delete,
    Modify,
}

/// One file that differs between the two listings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Change {
    /// Path relative to the skill folder, in the local spelling when the file
    /// exists on both sides.
    pub path: String,
    pub kind: Kind,
    /// Relative path on disk, when the file exists locally.
    pub local: Option<String>,
    /// Remote blob SHA, when the file exists remotely.
    pub remote_sha: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Classified {
    /// Sorted by path.
    pub changes: Vec<Change>,
    pub unchanged: usize,
}

/// Pair the two `(relative path, blob SHA)` listings and keep what differs.
///
/// Paths are matched without regard to case, exactly as
/// [`skill_watch::sig_of`] hashes them: a `skill.md` upstream and a `SKILL.md`
/// on disk with the same bytes count as the same file there, so they must here,
/// or the diff would list a change the badge does not see.
pub(crate) fn classify(local: &[(String, String)], remote: &[(String, String)]) -> Classified {
    type Side<'a> = Option<&'a (String, String)>;
    let mut by_key: BTreeMap<String, (Side<'_>, Side<'_>)> = BTreeMap::new();
    for l in local {
        by_key.entry(l.0.to_lowercase()).or_default().0 = Some(l);
    }
    for r in remote {
        by_key.entry(r.0.to_lowercase()).or_default().1 = Some(r);
    }
    let mut changes = Vec::new();
    let mut unchanged = 0usize;
    for (_, sides) in by_key {
        match sides {
            (Some(l), Some(r)) if l.1 == r.1 => unchanged += 1,
            (Some(l), Some(r)) => changes.push(Change {
                path: l.0.clone(),
                kind: Kind::Modify,
                local: Some(l.0.clone()),
                remote_sha: Some(r.1.clone()),
            }),
            (Some(l), None) => changes.push(Change {
                path: l.0.clone(),
                kind: Kind::Add,
                local: Some(l.0.clone()),
                remote_sha: None,
            }),
            (None, Some(r)) => changes.push(Change {
                path: r.0.clone(),
                kind: Kind::Delete,
                local: None,
                remote_sha: Some(r.1.clone()),
            }),
            (None, None) => {}
        }
    }
    Classified { changes, unchanged }
}

/// The remote skill's blobs, relative to its folder, with the same exclusions
/// the local walk applies — a `.DS_Store` committed upstream must not show up
/// as a file the user "deleted".
fn remote_blobs(tree: &[TreeEntry], root: &str) -> Vec<(String, String)> {
    let prefix = format!("{}/", root.trim_matches('/'));
    tree.iter()
        .filter(|e| e.kind == "blob")
        .filter_map(|e| {
            let head = e.path.get(..prefix.len())?;
            if !head.eq_ignore_ascii_case(&prefix) {
                return None;
            }
            let within = &e.path[prefix.len()..];
            if within.is_empty() || skill_watch::is_skipped(within) {
                return None;
            }
            Some((within.to_string(), e.sha.clone()))
        })
        .collect()
}

static BLOBS: Mutex<Option<HashMap<String, Vec<u8>>>> = Mutex::new(None);

fn blob(gh: &GitHubClient, repo: &str, sha: &str) -> Result<Vec<u8>> {
    let key = format!("{}|{repo}|{sha}", gh.host());
    {
        let guard = BLOBS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(bytes) = guard.as_ref().and_then(|m| m.get(&key)) {
            return Ok(bytes.clone());
        }
    }
    let bytes = gh.get_blob_bytes(repo, sha)?;
    let mut guard = BLOBS.lock().unwrap_or_else(|e| e.into_inner());
    let cache = guard.get_or_insert_with(HashMap::new);
    // Dropped wholesale rather than evicted: it only ever holds the files of
    // the few skills someone is reviewing.
    if cache.len() >= BLOB_CACHE_MAX {
        cache.clear();
    }
    cache.insert(key, bytes.clone());
    Ok(bytes)
}

/// Text worth handing to the diff viewer, or `None` for a binary or oversized
/// file — which is then listed without an inline diff.
fn as_text(bytes: &[u8]) -> Option<String> {
    if bytes.len() > MAX_TEXT_BYTES || bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes.to_vec()).ok()
}

fn read_local(folder: &Path, rel: &str) -> Result<Vec<u8>> {
    Ok(std::fs::read(
        folder.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR)),
    )?)
}

/// An entry listed without inline content — binary or too large to render.
fn opaque(path: &str, action: &str) -> DiffEntry {
    DiffEntry {
        path: path.to_string(),
        action: action.to_string(),
        old_content: None,
        new_content: None,
        unified: String::new(),
    }
}

/// Compare one skill folder against its remote counterpart.
///
/// `gh` is `None` exactly when the plugin has no source repo; the caller does
/// not build a client it would never use.
pub fn compute(gh: Option<&GitHubClient>, args: &SkillDiffArgs) -> Result<SkillDiff> {
    let folder = Path::new(&args.folder);
    let local = if !args.folder.trim().is_empty() && folder.is_dir() {
        skill_watch::content_entries(folder)
    } else {
        Vec::new()
    };

    let source = args
        .plugin_source
        .as_ref()
        .filter(|s| !s.repo.trim().is_empty());
    let (remote, repo, r#ref, commit) = match (gh, source) {
        (Some(gh), Some(src)) => {
            // A failed read propagates. Answering with an empty remote side
            // would present every local file as an addition — the same
            // "failed read is not an empty one" rule the sweep lives by.
            let (head, tree) = gh.list_tree(&src.repo, &src.r#ref)?;
            let root = {
                let base = src.path.trim_matches('/');
                let rel = args.relative_path.trim_matches('/');
                if base.is_empty() {
                    rel.to_string()
                } else {
                    format!("{base}/{rel}")
                }
            };
            let short: String = head.chars().take(7).collect();
            (
                Some(remote_blobs(&tree, &root)),
                src.repo.clone(),
                src.r#ref.clone(),
                short,
            )
        }
        _ => (None, String::new(), String::new(), String::new()),
    };
    let remote_known = remote.is_some();
    let classified = classify(&local, remote.as_deref().unwrap_or(&[]));

    let mut entries = Vec::with_capacity(classified.changes.len());
    for ch in &classified.changes {
        let new_text = match &ch.local {
            Some(rel) => Some(as_text(&read_local(folder, rel)?)),
            None => None,
        };
        let old_text = match (&ch.remote_sha, gh) {
            (Some(sha), Some(gh)) => Some(as_text(&blob(gh, &repo, sha)?)),
            _ => None,
        };
        entries.push(match ch.kind {
            Kind::Add => match new_text.flatten() {
                Some(new) => admin_drafts::diff_entry_add(&ch.path, &new),
                None => opaque(&ch.path, "add"),
            },
            Kind::Delete => match old_text.flatten() {
                Some(old) => admin_drafts::diff_entry_delete(&ch.path, &old),
                None => opaque(&ch.path, "delete"),
            },
            Kind::Modify => match (old_text.flatten(), new_text.flatten()) {
                (Some(old), Some(new)) => admin_drafts::diff_entry_modify(&ch.path, &old, &new),
                _ => opaque(&ch.path, "modify"),
            },
        });
    }

    tracing::debug!(
        "skill_diff {}: {} changed, {} unchanged (remote {})",
        args.relative_path,
        entries.len(),
        classified.unchanged,
        if remote_known { "read" } else { "none" }
    );
    Ok(SkillDiff {
        remote_known,
        repo,
        r#ref,
        commit,
        entries,
        unchanged: classified.unchanged,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(path: &str, sha: &str) -> (String, String) {
        (path.to_string(), sha.to_string())
    }

    #[test]
    fn classify_sorts_changes_by_kind() {
        let local = vec![
            e("SKILL.md", "a2"),
            e("references/new.md", "n1"),
            e("same.md", "s1"),
        ];
        let remote = vec![
            e("SKILL.md", "a1"),
            e("old.md", "o1"),
            e("same.md", "s1"),
        ];
        let c = classify(&local, &remote);
        assert_eq!(c.unchanged, 1);
        let kinds: Vec<(&str, Kind)> = c.changes.iter().map(|c| (c.path.as_str(), c.kind)).collect();
        assert_eq!(
            kinds,
            vec![
                ("old.md", Kind::Delete),
                ("references/new.md", Kind::Add),
                ("SKILL.md", Kind::Modify),
            ]
        );
        let modified = c.changes.iter().find(|c| c.kind == Kind::Modify).unwrap();
        assert_eq!(modified.remote_sha.as_deref(), Some("a1"));
        assert_eq!(modified.local.as_deref(), Some("SKILL.md"));
    }

    #[test]
    fn classify_matches_paths_without_case() {
        // Same bytes under a different case: the watcher's signature calls
        // these equal, so the diff must not list them.
        let c = classify(&[e("SKILL.md", "x")], &[e("skill.md", "x")]);
        assert!(c.changes.is_empty());
        assert_eq!(c.unchanged, 1);
    }

    #[test]
    fn classify_handles_one_sided_listings() {
        let only_local = classify(&[e("SKILL.md", "x")], &[]);
        assert_eq!(only_local.changes[0].kind, Kind::Add);
        let only_remote = classify(&[], &[e("SKILL.md", "x")]);
        assert_eq!(only_remote.changes[0].kind, Kind::Delete);
    }

    #[test]
    fn remote_blobs_keeps_only_the_skill_folder() {
        let tree = vec![
            TreeEntry { path: "skills/flow/SKILL.md".into(), kind: "blob".into(), sha: "1".into(), mode: String::new() },
            TreeEntry { path: "skills/flow/refs/a.md".into(), kind: "blob".into(), sha: "2".into(), mode: String::new() },
            TreeEntry { path: "skills/flow/.DS_Store".into(), kind: "blob".into(), sha: "3".into(), mode: String::new() },
            TreeEntry { path: "skills/flow".into(), kind: "tree".into(), sha: "4".into(), mode: String::new() },
            TreeEntry { path: "skills/flow-extra/SKILL.md".into(), kind: "blob".into(), sha: "5".into(), mode: String::new() },
        ];
        let blobs = remote_blobs(&tree, "Skills/Flow");
        assert_eq!(blobs, vec![e("SKILL.md", "1"), e("refs/a.md", "2")]);
    }
}
