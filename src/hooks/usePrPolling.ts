import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { useNavigate } from "react-router-dom";
import { useNotifications } from "@/stores/notifications";
import { useTrackingView } from "@/stores/trackingView";
import { createLogger } from "@/lib/logger";
import type { PrReviewRequested, PrStatusChange } from "@/lib/types";

const log = createLogger("pr-polling");

// The marketplace PR tracking (`["tracked-prs"]`) lists open PRs across every
// tracked marketplace repo AND each of its plugins' repos, so it is far more
// expensive than a per-PR status check. Refresh it at most once per minute.
// Invalidation only triggers a network refetch when the tracking view
// (Dashboard / Admin) is actually mounted, so it is free while you're elsewhere.
const TRACKED_PRS_MIN_MS = 60_000;

/**
 * Reacts to PR status transitions detected by the Rust poller
 * (`src-tauri/src/pr_poller.rs`), and keeps the marketplace PR tracking warm
 * while a view that shows it is mounted.
 *
 * The polling loop itself used to live here, as a `setInterval` issuing one
 * network call per open PR. That forced the webview to stay resident in the
 * tray purely to keep the timer alive — the single most expensive thing the app
 * did at rest. The loop now runs in Rust and this hook only listens:
 *
 * - `pr-status-changed` → refresh the dependent queries and raise the in-app
 *   toast. The backend raises the *native* toast instead whenever no window was
 *   visible to show this one, so the two never double up.
 * - `pr-review-requested` → a PR newly waits for your merge
 *   (`review_poller.rs`): same split, and the badge's query is refreshed.
 * - a slow timer, alive only while a window is, nudges `["tracked-prs"]`.
 */
export function usePrPolling() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const push = useNotifications((s) => s.push);
  const hydrate = useNotifications((s) => s.hydrate);

  // React to transitions found by the Rust poller.
  useEffect(() => {
    const un = listen<PrStatusChange>("pr-status-changed", (e) => {
      const { repo, number, title, status } = e.payload;
      log.info(`PR #${number} ${repo} → ${status}`);
      // `native: false` on purpose: the backend already decided whether a
      // Windows toast was warranted (it fires one only when no window was
      // visible). Letting the store fall back to its `windowHidden` heuristic
      // would raise a second toast for the same event.
      push(
        {
          kind: status === "merged" ? "success" : "info",
          title: `PR #${number} ${status}`,
          body: `${repo} — ${title}`,
        },
        { native: false }
      );
      qc.invalidateQueries({ queryKey: ["pr-history"] });
      qc.invalidateQueries({ queryKey: ["pending-prs"] });
      qc.invalidateQueries({ queryKey: ["remote-skills"] });
    });
    return () => {
      un.then((fn) => fn());
    };
  }, [qc, push]);

  // PRs newly waiting for this user's merge, found by the Rust review pass.
  useEffect(() => {
    const un = listen<PrReviewRequested>("pr-review-requested", (e) => {
      const { prs, title, body, announced } = e.payload;
      const refs = prs.map((p) => `${p.repo}#${p.number}`).join(", ");
      log.info(`${prs.length} PR(s) à valider : ${refs}`);
      if (announced) {
        // No window was visible: the backend raised the native toast and wrote
        // the bell's history. A webview kept alive while hidden still has to
        // read that entry back, or the bell would miss it until a restart.
        void hydrate();
      } else {
        push(
          {
            kind: "info",
            title,
            body,
            onClick: () => navigate("/tracking"),
          },
          { native: false }
        );
      }
      // The badge and the dashboard read this query.
      qc.invalidateQueries({ queryKey: ["tracked-prs"] });
    });
    return () => {
      un.then((fn) => fn());
    };
  }, [qc, push, hydrate, navigate]);

  // Keep the marketplace PR tracking fresh while the tracking view is open.
  //
  // "Invalidate-only, so it is free while you are elsewhere" was wrong: the
  // taskbar badge keeps `["tracked-prs"]` mounted at App level whenever any
  // marketplace is tracked, so the query is *always* active and invalidating it
  // always refetched — one `can_push`, one `/user`, one PR listing per tracked
  // repo, plus the same again per plugin repo, every minute, on every tab. Gate
  // it on the view that actually displays PRs; everywhere else the badge lives
  // off the 5-minute staleness like any other query.
  const lastTrackedRef = useRef<number>(0);
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      if (!useTrackingView.getState().active) return;
      if (Date.now() - lastTrackedRef.current < TRACKED_PRS_MIN_MS) return;
      lastTrackedRef.current = Date.now();
      qc.invalidateQueries({ queryKey: ["tracked-prs"] });
    };
    const handle = window.setInterval(tick, TRACKED_PRS_MIN_MS);
    return () => window.clearInterval(handle);
  }, [qc]);
}
