// Session totals only. Never pass Steam objects or user text to the mailbox.
export const displayDiagnostics = {
  activity_hook: false,
  notification_hook: false,
  activity_maps: 0,
  activity_reads: 0,
  activity_changed: 0,
  cache_reads: 0,
  cache_changed: 0,
  notifications: 0,
  notifications_changed: 0,
  errors: 0,
};

export function recordNotification<T>(source: T, result: T): T {
  displayDiagnostics.notifications++;
  if (result !== source) displayDiagnostics.notifications_changed++;
  return result;
}
