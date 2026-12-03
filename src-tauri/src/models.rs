//! Domain types — port of src/models.py.
//!
//! Every struct derives Serialize/Deserialize so it crosses the Tauri IPC boundary
//! cleanly. `serde(rename_all = "camelCase")` mirrors the JS-friendly shape
//! used by the React frontend; the Python originals used snake_case fields
//! mapped to JSON via `dataclasses.asdict()`.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallState {
    NotInstalled,
    Installed,
    Outdated,
    LocalOnly,
    Unknown,
}

impl Default for InstallState {
    fn default() -> Self {
        InstallState::Unknown
    }
}

/// Where a local skill folder stands relative to its plugin's remote repo.
///
/// Replaces the old boolean "dirty" flag, which could only ever say "the bytes
/// under this folder moved since I first saw it" — and therefore could not tell
/// an addition from an edit, said nothing about deletions, and silently read
/// "clean" for a folder it had never seen before (a fresh install, a wiped
/// baseline, a skill created outside the app).
///
/// Computed by [`crate::skill_watch`], which owns the state; the refresh
/// pipeline feeds it what the remote holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillSync {
    /// Byte-for-byte identical to the remote (git blob SHAs match).
    Synced,
    /// The remote has this skill, the local copy differs, and the difference is
    /// *yours* — the folder no longer hashes to what we last confirmed against
    /// the remote.
    Modified,
    /// The remote has this skill and holds something else, but the local folder
    /// is untouched since the last confirmed sync — so the difference is
    /// upstream's: a newer plugin version exists and has not been installed
    /// here yet.
    ///
    /// Deliberately **not** [`Self::Modified`]. The remote tree is read at the
    /// plugin's tracked ref (branch HEAD), while the local copy is the version
    /// actually installed, so every upstream release used to turn every skill
    /// in the plugin amber — and `is_actionable` then offered them all up in
    /// the Changes tab, one click away from pushing the *older* content back
    /// over the release that superseded it.
    Outdated,
    /// The remote does not have this skill — a local addition to push.
    New,
    /// The remote has this skill, the local folder is gone.
    Deleted,
    /// Not decidable: the remote listing failed and no baseline settles it.
    /// Deliberately distinct from `Synced` — claiming "nothing to do" when we
    /// simply could not look is the failure mode this whole type exists to end.
    Unknown,
}

impl Default for SkillSync {
    fn default() -> Self {
        SkillSync::Unknown
    }
}

impl SkillSync {
    /// Whether this state is something the user may want to push upstream.
    ///
    /// [`Self::Outdated`] is excluded on purpose: pushing it would send the
    /// installed (older) content back over the newer release upstream. What it
    /// wants is a plugin upgrade, which is a different button.
    pub fn is_actionable(self) -> bool {
        matches!(self, SkillSync::Modified | SkillSync::New | SkillSync::Deleted)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// `version:` from the SKILL.md frontmatter, when the author put one there.
    ///
    /// A skill's own version, not its plugin's: the two move independently —
    /// a plugin release usually touches one skill out of twenty. Absent for a
    /// skill the disk does not hold, since the remote listing reads the tree
    /// and never opens the files.
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub folder: Option<PathBuf>,
    /// The path [`crate::skill_watch`] keys this skill's sync status on.
    ///
    /// Same as `folder` for an installed skill. It also gets filled in for a
    /// skill the remote has but the disk does not — where `folder` is `None`
    /// precisely because nothing is installed — so a locally deleted skill can
    /// still carry a status. Keeping it separate leaves `folder`'s meaning
    /// ("there is a directory here") intact for every other caller.
    #[serde(default)]
    pub watch_folder: Option<PathBuf>,
    #[serde(default, rename = "skillMdPath")]
    pub skill_md_path: Option<PathBuf>,
    #[serde(default)]
    pub relative_path: String,
    #[serde(default)]
    pub plugin_name: Option<String>,
    #[serde(default)]
    pub marketplace_name: Option<String>,
    #[serde(default)]
    pub remote_present: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSource {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub repo: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub r#ref: String,
    #[serde(default)]
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    pub name: String,
    pub marketplace_name: String,
    #[serde(default)]
    pub installed_version: Option<String>,
    #[serde(default)]
    pub latest_version: Option<String>,
    #[serde(default)]
    pub install_path: Option<PathBuf>,
    #[serde(default)]
    pub git_commit_sha: Option<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub skills: Vec<Skill>,
    #[serde(default)]
    pub remote_present: bool,
    /// Whether the plugin repo's skill listing was actually read this refresh.
    /// `false` means "we could not look" — a VPN-gated Gitea, a rate limit — and
    /// every `remote_present: false` on the skills below is then meaningless.
    /// Without this flag a failed listing is indistinguishable from an empty one,
    /// which would flag every installed skill as a local addition.
    #[serde(default)]
    pub skills_remote_known: bool,
    /// The plugin repo's HEAD moved since this version was installed, without the
    /// manifest version changing. Kept apart from [`InstallState`] on purpose:
    /// "outdated" means a new *version* was published, this means the tracked ref
    /// simply holds different bytes.
    #[serde(default)]
    pub remote_content_changed: bool,
    #[serde(default)]
    pub install_state: InstallState,
    #[serde(default)]
    pub manifest: Option<serde_json::Value>,
    #[serde(default)]
    pub source: Option<PluginSource>,
    /// None = no entry in `enabledPlugins` (Claude Code treats as disabled).
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub last_updated: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Marketplace {
    pub name: String,
    pub source_kind: String,
    #[serde(default)]
    pub source_repo: String,
    #[serde(default)]
    pub source_path: String,
    #[serde(default)]
    pub install_location: String,
    #[serde(default)]
    pub plugins: Vec<Plugin>,
    #[serde(default)]
    pub owned: bool,
    #[serde(default)]
    pub editable: bool,
    /// The token's user may merge into the source repo's default branch
    /// (`GitHubClient::can_merge`). Unlike `editable`, this is what makes
    /// someone a reviewer: every contributor has push rights.
    #[serde(default)]
    pub can_merge: bool,
    #[serde(default)]
    pub remote_browseable: bool,
    #[serde(default)]
    pub installed: bool,
    #[serde(default)]
    pub last_updated: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserSkill {
    pub name: String,
    pub folder: PathBuf,
    #[serde(default)]
    pub description: String,
    /// `version:` from the frontmatter, like [`Skill::version`].
    #[serde(default)]
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFile {
    pub path: PathBuf,
    pub is_dir: bool,
    pub skill_name: String,
    #[serde(default)]
    pub plugin_name: Option<String>,
    #[serde(default)]
    pub marketplace_name: Option<String>,
}
