import { byId, message, setPending } from './presentation.js';
import { createAccess } from './access.js';
import { createCatalog } from './catalog.js';
import { createFieldLabels } from './fieldLabels.js';
import { createAnalytics } from './analytics.js';

const checking = byId('checking');
const login = byId('login');
const dashboard = byId('dashboard');
const pageTitle = byId('page-title');
const showAccess = byId('show-access');
const showAnalytics = byId('show-analytics');
const analyticsView = byId('analytics-view');
const showCatalog = byId('show-catalog');
const showFieldLabels = byId('show-field-labels');
const fieldLabelsView = byId('field-labels-view');
const catalogView = byId('catalog-view');
const logout = byId('logout');
const password = byId('password');
const notice = byId('dashboard-notice');
const loginForm = byId('login-form');
const analyticsMessage = byId('analytics-message');

let session = new AbortController();
const requests = { authenticatedRequest, sessionSignal: () => session.signal };
const catalog = createCatalog(requests);
const fieldLabels = createFieldLabels(requests);
const access = createAccess({
  ...requests, notice,
  showAccess: () => showDashboardSection('access'),
  onOwnersChanged(keys) {
    if (analytics.setOwners(keys) && !analyticsView.hidden) void analytics.refresh();
  },
});
const analytics = createAnalytics({
  authenticatedRequest, refreshKeys: access.refreshKeys,
  openAnalyticsKey: id => access.openAnalyticsKey(id, analytics.filters()),
});

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(url, { method = 'GET', data, signal, importId } = {}) {
  const options = { method, signal, credentials: 'same-origin', cache: 'no-store' };
  if (method !== 'GET') {
    const binary = data instanceof Blob;
    options.headers = { 'Content-Type': binary ? data.type : 'application/json', 'X-Matrix-Admin': '1' };
    if (importId) options.headers['X-Matrix-Import-Id'] = importId;
    if (data !== undefined) options.body = binary ? data : JSON.stringify(data);
  }
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError('Не удалось связаться с сервером. Повторите попытку.');
  }
  if (response.status === 204) return;
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(body?.error || 'Сервер отклонил запрос. Повторите попытку.', response.status);
  if (!body) throw new ApiError('Сервер прислал некорректный ответ. Повторите попытку.', response.status);
  return body;
}

async function authenticatedRequest(url, options = {}) {
  const signal = options.signal ? AbortSignal.any([session.signal, options.signal]) : session.signal;
  try {
    return await request(url, { ...options, signal });
  } catch (error) {
    if (!signal.aborted && error.status === 401) showLogin('Сеанс завершён. Войдите снова.');
    throw error;
  }
}

function showLogin(text = '') {
  session.abort();
  access.reset();
  analytics.reset();
  catalog.reset();
  fieldLabels.reset();
  checking.hidden = true;
  dashboard.hidden = true;
  logout.hidden = true;
  login.hidden = false;
  loginForm.reset();
  message(byId('login-error'), text, true);
  password.focus();
}

function showDashboard() {
  session = new AbortController();
  password.value = '';
  checking.hidden = true;
  login.hidden = true;
  dashboard.hidden = false;
  logout.hidden = false;
  showDashboardSection('access');
  pageTitle.focus();
  access.start();
}

function showDashboardSection(section) {
  for (const region of dashboard.querySelectorAll('[data-dashboard-view]')) {
    region.hidden = region.dataset.dashboardView !== section;
  }
  const sections = [
    ['access', showAccess, 'Управление доступом'],
    ['analytics', showAnalytics, 'Аналитика'],
    ['catalog', showCatalog, 'Каталог баз'],
    ['field-labels', showFieldLabels, 'Поля поиска'],
  ];
  for (const [name, button, title] of sections) {
    button.setAttribute('aria-pressed', String(section === name));
    if (section === name) pageTitle.textContent = title;
  }
  if (section !== 'catalog') catalog.cancel();
  if (section !== 'field-labels') fieldLabels.cancel();
  if (section !== 'analytics') analytics.cancel();
}

showAccess.addEventListener('click', () => {
  if (showAccess.getAttribute('aria-pressed') === 'true') return;
  showDashboardSection('access');
  pageTitle.focus();
});
showAnalytics.addEventListener('click', () => {
  if (!analyticsView.hidden) return;
  showDashboardSection('analytics');
  pageTitle.focus();
  void analytics.refresh();
});
showCatalog.addEventListener('click', () => {
  if (!catalogView.hidden) return;
  showDashboardSection('catalog');
  pageTitle.focus();
  void catalog.refresh();
});
showFieldLabels.addEventListener('click', () => {
  if (!fieldLabelsView.hidden) return;
  showDashboardSection('field-labels');
  pageTitle.focus();
  void fieldLabels.refresh();
});

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = password.value;
  setPending(loginForm, true);
  message(byId('login-error'));
  try {
    await request('/api/session', { method: 'POST', data: { password: value } });
    showDashboard();
  } catch (error) {
    message(byId('login-error'), error.message, true);
    password.value = '';
  } finally {
    setPending(loginForm, false);
    if (!login.hidden) password.focus();
  }
});

logout.addEventListener('click', async () => {
  logout.disabled = true;
  try {
    await authenticatedRequest('/api/session', { method: 'DELETE' });
    showLogin();
  } catch (error) {
    if (!session.signal.aborted) {
      const activeNotice = !analyticsView.hidden ? analyticsMessage
        : !fieldLabelsView.hidden ? fieldLabels.notice : !catalogView.hidden ? catalog.notice : notice;
      message(activeNotice, error.message, true);
    }
  } finally { logout.disabled = false; }
});

request('/api/session').then(({ authenticated }) => {
  if (authenticated) showDashboard();
  else showLogin();
}, (error) => showLogin(error.message));
