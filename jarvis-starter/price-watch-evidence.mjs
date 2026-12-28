// A check timestamp alone can also describe an empty or failed attempt.
export function currentTargetPrice(watch, nowMs) {
  if (!watch || watch.lastError || watch.lastObservationStatus !== 'ok' ||
      !watch.lastObservedAt || watch.lastObservedAt !== watch.lastCheckedAt) return false;
  const age = nowMs - Date.parse(watch.lastObservedAt);
  const interval = watch.checkIntervalMinutes ?? 180;
  const {lastPriceDkk:price, targetPriceDkk:target} = watch;
  return Number.isFinite(interval) && age >= 0 && age < Math.min(1440, interval) * 60000 &&
    Number.isFinite(price) && price > 0 && Number.isFinite(target) && price <= target;
}
