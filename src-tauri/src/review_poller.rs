//! "Nouvelle PR à valider" — a background pass that announces PRs newly
//! waiting for *your* merge.
//!
//! The review queue used to surface only as a count: the taskbar badge and the
//! dashboard's "N à valider", both drawn by the frontend. In tray mode the
//! window is destroyed, so a reviewer whose app lives in the tray was never told
//! anything; and the count itself was shown to every contributor, because
//! "may merge" was approximated by push rights (see `GitHubClient::can_merge`).
//!
//! Each pass runs [`commands::collect_tracked_prs`] in
//! [`TrackMode::ReviewQueue`] — only repos the user can merge into are even
//! listed — and compares the result with the PRs already announced, persisted
//! in `config/pr_review_seen.json`. Only the difference is announced:
//!
//!   * a visible window gets [`EVENT`] and raises the in-app toast itself;
//!   * otherwise this thread raises the native toast and records the entry in
//!     the bell's history (`notification_history`), so it is still there when
//!     the window comes back.
//!
//! Each tick re-reads settings; `ui.notifications.pr.review` off (or PR polling
//! off) stops the pass altogether rather than merely muting it.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::commands::{self, TrackMode, TrackedPr};
use crate::config;
use crate::installer::atomic_write_json;
use crate::notification_history::{self, StoredNotification};

/// Emitted when PRs newly await the user's merge. Payload: [`PrReviewRequested`].
pub const EVENT: &str = "pr-review-requested";

const FILE_NAME: &str = "pr_review_seen.json";
/// A review notice is not urgent to the second, and every pass lists the PRs of
/// each repo the user can merge into.
const INTERVAL_SECS: u64 = 300;
/// Stay out of the way of the launch-time refresh.
const STARTUP_DELAY_SECS: u64 = 90;
/// Idle step while the pass is switched off, short enough that re-enabling it
/// in Settings feels immediate.
const DISABLED_POLL_SECS: u64 = 60;
/// How long a PR stays "already announced" after it was last seen. Absence from
/// one pass proves nothing — a repo may simply have been unreachable — so an
/// entry is not dropped the moment it goes missing, or it would be announced
/// again when the VPN comes back.
const FORGET_AFTER_DAYS: u64 = 30;
/// Lines listed in a toast before "… et N autre(s)".
const MAX_LISTED: usize = 3;

static STARTED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrReviewRequested {
    pub prs: Vec<TrackedPr>,
    /// Same wording on both sides: built here once, shown as-is by the UI.
    pub title: String,
    pub body: String,
    /// No window was visible: the native toast has been raised and the entry
    /// written to the bell's history already. The UI must not announce it again.
    pub announced: bool,
}

/// Arm the poller. Idempotent: subsequent calls are no-ops.
pub fn start(app: AppHandle) {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("review-poller".into())
        .spawn(move || worker(app));
    tracing::info!("review_poller: background review-queue pass armed");
}

fn worker(app: AppHandle) {
    std::thread::sleep(Duration::from_secs(STARTUP_DELAY_SECS));
    loop {
        let settings = config::load_settings();
        if !settings.ui.pr_polling_enabled || !settings.ui.notify_pr_review {
            std::thread::sleep(Duration::from_secs(DISABLED_POLL_SECS));
            continue;
        }
        tick(&app, &settings);
        std::thread::sleep(Duration::from_secs(INTERVAL_SECS));
    }
}

fn tick(app: &AppHandle, settings: &config::Settings) {
    let queue = commands::collect_tracked_prs(None, TrackMode::ReviewQueue);
    let seen = load_seen();
    // Seeding with nothing to seed proves nothing: an offline first pass would
    // write an empty set, and the next, online one would then announce every PR
    // already open. Stay in seeding mode until there is something to record.
    if seen.is_none() && queue.is_empty() {
        return;
    }
    let keys: Vec<String> = queue.iter().map(pr_key).collect();
    let (fresh_keys, next) = diff_fresh(seen.as_ref(), &keys, today());
    if let Err(e) = save_seen(&next) {
        // Not fatal, but the same PRs will be announced again next pass.
        tracing::warn!("review_poller: could not persist {FILE_NAME}: {e}");
    }
    if seen.is_none() {
        tracing::info!(
            "review_poller: first pass, {} PR(s) awaiting your merge recorded without notice",
            next.len()
        );
        return;
    }
    // A plugin repo listed by two marketplaces yields the same PR twice.
    let mut listed: HashSet<String> = HashSet::new();
    let fresh: Vec<TrackedPr> = queue
        .into_iter()
        .filter(|pr| {
            let key = pr_key(pr);
            fresh_keys.contains(&key) && listed.insert(key)
        })
        .collect();
    if fresh.is_empty() {
        return;
    }
    tracing::info!(
        "review_poller: {} new PR(s) awaiting your merge: {}",
        fresh.len(),
        fresh
            .iter()
            .map(|p| format!("{}#{}", p.repo, p.number))
            .collect::<Vec<_>>()
            .join(", ")
    );
    announce(app, settings, fresh);
}

fn announce(app: &AppHandle, settings: &config::Settings, prs: Vec<TrackedPr>) {
    let (title, body) = summary(&prs);
    let ui_visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if !ui_visible {
        // The bell is in-app: record the entry even when native toasts are off,
        // so the window shows it when it comes back.
        let now_ms = chrono::Utc::now().timestamp_millis();
        let entry = StoredNotification {
            id: format!("{now_ms}-review"),
            kind: "info".to_string(),
            title: title.clone(),
            body: Some(body.clone()),
            created_at: now_ms,
        };
        if let Err(e) = notification_history::add(entry) {
            tracing::warn!("review_poller: could not record the notification: {e}");
        }
        let ui = &settings.ui;
        if ui.native_notifications_enabled && ui.notify_info {
            let res = app
                .notification()
                .builder()
                .title(&title)
                .body(&body)
                .show();
            if let Err(e) = res {
                tracing::debug!("review_poller: native notification failed: {e}");
            }
        }
    }
    // Emitted either way: a window that exists but is hidden still refreshes
    // its badge and re-reads the bell's history.
    let payload = PrReviewRequested {
        prs,
        title,
        body,
        announced: !ui_visible,
    };
    if let Err(e) = app.emit(EVENT, &payload) {
        tracing::debug!("review_poller: emit failed: {e}");
    }
}

/// Toast title and body for `prs` (never empty).
fn summary(prs: &[TrackedPr]) -> (String, String) {
    if let [pr] = prs {
        let mut body = format!("{} #{} — {}", pr.repo, pr.number, pr.title);
        if !pr.author.is_empty() {
            body.push_str(&format!("\npar {}", pr.author));
        }
        return ("Nouvelle PR à valider".to_string(), body);
    }
    let mut lines: Vec<String> = prs
        .iter()
        .take(MAX_LISTED)
        .map(|pr| format!("{} #{} — {}", pr.repo, pr.number, pr.title))
        .collect();
    if prs.len() > MAX_LISTED {
        lines.push(format!("… et {} autre(s)", prs.len() - MAX_LISTED));
    }
    (format!("{} nouvelles PR à valider", prs.len()), lines.join("\n"))
}

/// Identity of a PR across passes. The forge is part of it: two instances can
/// host a repo under the same `owner/name`.
fn pr_key(pr: &TrackedPr) -> String {
    format!("{}|{}#{}", pr.base_url, pr.repo, pr.number)
}

/// Days since the Unix epoch, UTC.
fn today() -> u64 {
    (chrono::Utc::now().timestamp().max(0) as u64) / 86_400
}

/// Which of `current` were never announced, and the set to persist next.
///
/// `seen = None` means there is no record yet: everything is recorded and
/// nothing is fresh. Entries not seen for [`FORGET_AFTER_DAYS`] are dropped;
/// the rest are stamped with `today`. Day granularity is deliberate: the file
/// then changes only when a PR appears or the date does, and
/// `atomic_write_json` skips every other rewrite.
fn diff_fresh(
    seen: Option<&BTreeMap<String, u64>>,
    current: &[String],
    today: u64,
) -> (HashSet<String>, BTreeMap<String, u64>) {
    let mut next: BTreeMap<String, u64> = seen
        .map(|s| {
            s.iter()
                .filter(|(_, day)| today.saturating_sub(**day) < FORGET_AFTER_DAYS)
                .map(|(k, d)| (k.clone(), *d))
                .collect()
        })
        .unwrap_or_default();
    let mut fresh = HashSet::new();
    for key in current {
        let known = seen.map(|s| s.contains_key(key)).unwrap_or(true);
        if !known {
            fresh.insert(key.clone());
        }
        next.insert(key.clone(), today);
    }
    (fresh, next)
}

fn file() -> PathBuf {
    config::app_settings_dir().join(FILE_NAME)
}

/// `None` when there is no usable record — absent, or unreadable. An unreadable
/// file is treated as absent: re-seeding silently beats announcing every PR
/// already open.
fn load_seen() -> Option<BTreeMap<String, u64>> {
    let f = file();
    let raw = fs::read_to_string(&f).ok()?;
    match serde_json::from_str::<BTreeMap<String, u64>>(&raw) {
        Ok(m) => Some(m),
        Err(e) => {
            tracing::warn!("review_poller: {FILE_NAME} unreadable, re-seeding: {e}");
            None
        }
    }
}

/// A `BTreeMap` serialises in key order, so an unchanged set renders to the
/// same bytes and the write is skipped.
fn save_seen(seen: &BTreeMap<String, u64>) -> crate::error::Result<()> {
    let value = serde_json::to_value(seen)?;
    atomic_write_json(&file(), &value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn first_pass_records_without_announcing() {
        let (fresh, next) = diff_fresh(None, &keys(&["a#1", "a#2"]), 100);
        assert!(fresh.is_empty());
        assert_eq!(next.len(), 2);
        assert_eq!(next["a#1"], 100);
    }

    #[test]
    fn only_unseen_prs_are_fresh() {
        let seen: BTreeMap<String, u64> = [("a#1".to_string(), 99)].into();
        let (fresh, next) = diff_fresh(Some(&seen), &keys(&["a#1", "a#2"]), 100);
        assert_eq!(fresh, HashSet::from(["a#2".to_string()]));
        assert_eq!(next["a#1"], 100, "a PR still open is re-stamped");
        assert_eq!(next["a#2"], 100);
    }

    #[test]
    fn absent_pr_is_kept_until_it_expires() {
        let seen: BTreeMap<String, u64> =
            [("a#1".to_string(), 80), ("a#2".to_string(), 60)].into();
        let (fresh, next) = diff_fresh(Some(&seen), &[], 100);
        assert!(fresh.is_empty());
        assert!(next.contains_key("a#1"), "20 days absent: still remembered");
        assert!(!next.contains_key("a#2"), "40 days absent: forgotten");
    }

    #[test]
    fn a_pr_missed_by_one_pass_is_not_announced_twice() {
        let seen: BTreeMap<String, u64> = [("a#1".to_string(), 100)].into();
        let (_, after_gap) = diff_fresh(Some(&seen), &[], 101);
        let (fresh, _) = diff_fresh(Some(&after_gap), &keys(&["a#1"]), 102);
        assert!(fresh.is_empty());
    }

    #[test]
    fn duplicate_keys_are_announced_once() {
        let seen = BTreeMap::new();
        let (fresh, next) = diff_fresh(Some(&seen), &keys(&["a#1", "a#1"]), 100);
        assert_eq!(fresh.len(), 1);
        assert_eq!(next.len(), 1);
    }
}
