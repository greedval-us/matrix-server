import { responses } from './responses.ts';
import type { Requests, AccessKey, Snapshot } from './contracts.ts';
import { byId, errorMessage, element, message } from './presentation.ts';
import { createAnalyticsView } from './analyticsView.ts';
import { analyticsCsv } from './analyticsCsv.ts';
export { analyticsCsv };

interface AnalyticsOptions extends Pick<Requests, 'authenticatedRequest'> {
  openAnalyticsKey(id: string): void;
  refreshKeys(): Promise<void>;
}

export function createAnalytics({ authenticatedRequest, openAnalyticsKey, refreshKeys }: AnalyticsOptions) {
  const analyticsView = byId('analytics-view');
  const analyticsDays = byId('analytics-days', 'select');
  const analyticsOwner = byId('analytics-owner', 'select');
  const analyticsResult = byId('analytics-result', 'select');
  const analyticsSort = byId('analytics-sort', 'select');
  const analyticsExport = byId('analytics-export', 'button');
  const analyticsContent = byId('analytics-content');
  const analyticsMessage = byId('analytics-message');
  let analyticsRequest: AbortController | undefined;
  let analyticsSnapshot: Snapshot | undefined;

  const view = createAnalyticsView({ analyticsOwner, analyticsResult, analyticsSort, refreshAnalytics, openAnalyticsKey });

  function renderOwnerOptions(keys: AccessKey[]) {
    const selected = analyticsOwner.value;
    const owners = [...new Set(keys.map(({ label }) => label))].sort((a, b) => a.localeCompare(b, 'ru-RU'));
    const all = element('option', 'Все владельцы');
    all.value = '';
    const options = owners.map((owner) => {
      const option = element('option', owner);
      option.value = owner;
      return option;
    });
    analyticsOwner.replaceChildren(all, ...options);
    analyticsOwner.value = owners.includes(selected) ? selected : '';
    analyticsOwner.disabled = !owners.length;
    return analyticsOwner.value !== selected;
  }

  async function refreshAnalytics() {
    if (analyticsView.hidden) return;
    analyticsRequest?.abort();
    const controller = new AbortController();
    analyticsRequest = controller;
    analyticsContent.hidden = true;
    byId('analytics-metrics').hidden = true;
    analyticsSnapshot = undefined;
    analyticsExport.disabled = true;
    message(analyticsMessage, 'Загружаем аналитику…');
    const params = new URLSearchParams({ days: analyticsDays.value });
    if (analyticsOwner.value) params.set('owner', analyticsOwner.value);
    if (analyticsResult.value !== 'all') params.set('result', analyticsResult.value);
    try {
      const stats = await authenticatedRequest(responses.analytics, '/api/analytics?' + params, { signal: controller.signal });
      if (controller.signal.aborted) return;
      analyticsSnapshot = { stats, filters: Object.fromEntries(params) };
      view.renderAnalytics(stats);
      analyticsContent.hidden = false;
      byId('analytics-metrics').hidden = false;
      analyticsExport.disabled = false;
      message(analyticsMessage);
    } catch (error) {
      if (!controller.signal.aborted) message(analyticsMessage, errorMessage(error), true);
    }
  }

  function downloadAnalytics() {
    if (!analyticsSnapshot) return;
    const csv = analyticsCsv(analyticsSnapshot);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = element('a');
    link.href = url;
    link.download = 'matrix-analytics.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function reset() {
    analyticsRequest?.abort();
    byId('daily-rows').replaceChildren();
    byId('top-keys').replaceChildren();
    byId('analytics-owner-rows').replaceChildren();
    byId('analytics-operation-rows').replaceChildren();
    byId('analytics-search-field-rows').replaceChildren();
    byId('analytics-search-owner').textContent = '';
    byId('analytics-error-codes').replaceChildren();
    analyticsSnapshot = undefined;
    analyticsExport.disabled = true;
    analyticsDays.value = '7';
    analyticsResult.value = 'all';
    analyticsSort.value = 'requests';
    renderOwnerOptions([]);
  }

  analyticsDays.addEventListener('change', () => void refreshAnalytics());
  analyticsOwner.addEventListener('change', () => void refreshAnalytics());
  analyticsResult.addEventListener('change', () => void refreshAnalytics());
  analyticsSort.addEventListener('change', () => view.renderAnalyticsOperations(analyticsSnapshot?.stats.usage.operations ?? []));
  byId('analytics-refresh', 'button').addEventListener('click', () => {
    void refreshKeys();
    void refreshAnalytics();
  });
  analyticsExport.addEventListener('click', downloadAnalytics);

  return {
    refresh: refreshAnalytics,
    setOwners: renderOwnerOptions,
    reset,
    cancel: () => analyticsRequest?.abort(),
    filters: () => ({ days: analyticsDays.value, result: analyticsResult.value }),
  };
}
