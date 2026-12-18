// Read-only counts. Each domain retains its own review and execution policy.
export function approvalSummary({ secretary, groceries, development, email, calendar, energy, mcp, playbook }, now = Date.now()) {
  const pending = rows => (rows || []).filter(row => row.status === 'pending' && !row.expired &&
    (row.expiresAt == null || Date.parse(row.expiresAt) > now)).length;
  const counts = {
    secretary: pending(secretary),
    groceries: pending(groceries),
    development: (development || []).filter(job => ['pending', 'ready', 'draft_pr'].includes(job.status)).length,
    email: pending(email?.sortBatches) + pending(email?.drafts),
    calendar: pending(calendar),
    energy: pending(energy),
  };
  if (mcp) counts.mcp = pending(mcp);
  if (playbook) counts.playbook = playbook.filter(row => row.status === 'draft').length;
  return { ...counts, total: Object.values(counts).reduce((sum, n) => sum + n, 0) };
}
