import { useEffect, useRef, useState } from 'react';
import {
  checkForAppUpdate,
  hasAttemptedAutoReload,
  performManualAppUpdate,
  performSafeAutoReload,
} from '../services/versionCheckService';

interface UseAppAutoUpdateOptions {
  /** Return true whenever auto-reloading would interrupt in-flight user work (saving, syncing, generating, modal open). */
  getIsBusy: () => boolean;
}

/**
 * Polls ./version.json on tab focus/visibility and periodically.
 * Silently reloads idle tabs when a new deployment is live, or exposes a non-intrusive
 * update prompt while the user is actively working.
 */
export function useAppAutoUpdate({ getIsBusy }: UseAppAutoUpdateOptions) {
  const [pendingUpdateBuildId, setPendingUpdateBuildId] = useState<string | null>(null);
  const getIsBusyRef = useRef(getIsBusy);
  getIsBusyRef.current = getIsBusy;

  useEffect(() => {
    let lastCheckedAt = 0;
    const CHECK_COOLDOWN_MS = 60_000;
    const POLL_INTERVAL_MS = 3 * 60_000;

    const runCheck = async (force = false) => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (!force && now - lastCheckedAt < CHECK_COOLDOWN_MS) return;
      lastCheckedAt = now;

      const remoteBuildId = await checkForAppUpdate();
      if (!remoteBuildId) return;

      if (!getIsBusyRef.current() && !hasAttemptedAutoReload(remoteBuildId)) {
        const reloaded = await performSafeAutoReload(remoteBuildId);
        if (reloaded) return;
      }
      setPendingUpdateBuildId(remoteBuildId);
    };

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void runCheck(false);
      }
    };

    const intervalId = window.setInterval(() => {
      void runCheck(true);
    }, POLL_INTERVAL_MS);

    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
    };
  }, []);

  return {
    hasAppUpdate: Boolean(pendingUpdateBuildId),
    applyAppUpdate: () => {
      void performManualAppUpdate();
    },
  };
}
