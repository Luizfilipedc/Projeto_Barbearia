const appRoot = document.getElementById('app');
const THEME_STORAGE_KEY = 'barberflow_theme';

function loadInitialTheme() {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage restriction
  }
}

const state = {
  theme: loadInitialTheme(),
  checkingAuth: true,
  user: null,
  barbershop: null,
  snapshot: null,
  ownerUnlocked: false,
  ownerSummary: null,
  publicShops: [],
  publicSlug: new URLSearchParams(window.location.search).get('painel'),
  publicData: null,
  authMode: 'login',
  activeTab: 'live', // 'live' | 'owner'
  tickOffsetSec: 0,
  error: null,
  savedMsg: null,
  pinMsg: null,
  busy: false,
  modal: null,
};

applyTheme(state.theme);

let pollTimer = null;
let secTimer = null;

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCurrency(cents) {
  return ((Number(cents) || 0) / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function formatMmSs(totalSeconds) {
  const abs = Math.abs(Math.round(totalSeconds));
  const mins = Math.floor(abs / 60);
  const secs = abs % 60;
  const prefix = totalSeconds < 0 ? '+' : '';
  return `${prefix}${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatTime(iso) {
  return new Date(iso).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatRelativeMinutes(minutes) {
  if (minutes < -1) return `atrasado ${Math.abs(minutes)} min`;
  if (minutes >= -1 && minutes <= 1) return 'agora';
  if (minutes < 60) return `em ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `em ${h}h` : `em ${h}h${String(m).padStart(2, '0')}`;
}

function defaultDateTimeLocal() {
  const d = new Date(Date.now() + 30 * 60000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function apiRequest(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 403 && data.code === 'OWNER_LOCKED') {
      state.ownerUnlocked = false;
      state.ownerSummary = null;
    }
    throw new Error(data.error || `Erro (${res.status})`);
  }
  return data;
}

function statusMeta(code) {
  switch (code) {
    case 'free':
      return { cls: 'status-free', dot: 'dot-green' };
    case 'moderate':
      return { cls: 'status-moderate', dot: 'dot-amber' };
    case 'full':
      return { cls: 'status-full', dot: 'dot-rose' };
    case 'paused':
      return { cls: 'status-paused', dot: 'dot-blue' };
    default:
      return { cls: 'status-closed', dot: 'dot-gray' };
  }
}

function chairBadge(chair, isOvertime) {
  if (chair.status === 'free') return { cls: 'status-free', text: 'Livre' };
  if (chair.status === 'busy') {
    return isOvertime
      ? { cls: 'status-full', text: 'Tempo excedido' }
      : { cls: 'status-busy', text: 'Em atendimento' };
  }
  if (chair.status === 'paused') return { cls: 'status-paused', text: 'Em pausa' };
  return { cls: 'status-closed', text: 'Indisponível' };
}

function renderThemeToggleButton() {
  const label = state.theme === 'light' ? 'Modo escuro' : 'Modo claro';
  return `<button type="button" class="btn btn-secondary btn-sm" id="toggle-theme">${label}</button>`;
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    if (state.publicSlug) {
      loadPublicStatus(state.publicSlug, true);
    } else if (state.user) {
      loadDashboard(true);
      if (state.ownerUnlocked && state.activeTab === 'owner') {
        loadOwnerSummary(true);
      }
    }
  }, 15000);

  secTimer = setInterval(() => {
    state.tickOffsetSec += 1;
    updateLiveTimersInDom();
  }, 1000);
}

function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  if (secTimer) clearInterval(secTimer);
  pollTimer = null;
  secTimer = null;
}

function updateLiveTimersInDom() {
  const elEls = document.querySelectorAll('[data-elapsed-base]');
  for (const el of elEls) {
    const base = Number(el.getAttribute('data-elapsed-base'));
    el.textContent = formatMmSs(base + state.tickOffsetSec);
  }
  const remEls = document.querySelectorAll('[data-remaining-base]');
  for (const el of remEls) {
    const base = Number(el.getAttribute('data-remaining-base'));
    const curr = base - state.tickOffsetSec;
    const mode = el.getAttribute('data-remaining-mode');
    if (mode === 'public') {
      el.textContent = curr >= 0 ? `${Math.ceil(curr / 60)} min` : formatMmSs(curr);
    } else {
      el.textContent = formatMmSs(curr);
    }
    el.style.color = curr < 0 ? 'var(--danger-text)' : 'var(--busy-text)';
  }
  const progEls = document.querySelectorAll('[data-progress-expected]');
  for (const el of progEls) {
    const elapsedBase = Number(el.getAttribute('data-progress-elapsed'));
    const expectedSec = Number(el.getAttribute('data-progress-expected')) || 1;
    const pct = Math.min(100, Math.round(((elapsedBase + state.tickOffsetSec) / expectedSec) * 100));
    el.style.width = `${pct}%`;
    if (elapsedBase + state.tickOffsetSec > expectedSec) {
      el.classList.add('overtime');
    }
  }
}

async function init() {
  if (state.publicSlug) {
    await loadPublicStatus(state.publicSlug);
    startPolling();
    return;
  }

  try {
    const me = await apiRequest('/api/auth/me');
    state.user = me.user;
    state.barbershop = me.barbershop;
    state.ownerUnlocked = Boolean(me.owner_unlocked);
    await loadDashboard();
    if (state.ownerUnlocked) {
      await loadOwnerSummary(true);
    }
    startPolling();
  } catch {
    state.user = null;
    state.barbershop = null;
    state.ownerUnlocked = false;
    state.ownerSummary = null;
    state.publicShops = await apiRequest('/api/public/barbershops').catch(() => []);
  } finally {
    state.checkingAuth = false;
    render();
  }
}

async function loadDashboard(silent = false) {
  try {
    const snap = await apiRequest('/api/shop/dashboard');
    state.snapshot = snap;
    state.ownerUnlocked = Boolean(snap.owner_unlocked);
    state.tickOffsetSec = 0;
    state.error = null;
    if (!silent || !state.modal) render();
  } catch (err) {
    state.error = err.message;
    render();
  }
}

async function loadOwnerSummary(silent = false) {
  try {
    const summary = await apiRequest('/api/shop/owner/summary');
    state.ownerSummary = summary;
    state.ownerUnlocked = true;
    if (!silent || !state.modal) render();
  } catch {
    state.ownerUnlocked = false;
    state.ownerSummary = null;
    if (!silent) render();
  }
}

async function loadPublicStatus(slug, silent = false) {
  try {
    const data = await apiRequest(`/api/public/barbershops/${encodeURIComponent(slug)}/status`);
    state.publicData = data;
    state.tickOffsetSec = 0;
    state.error = null;
  } catch (err) {
    state.error = err.message;
  }
  state.checkingAuth = false;
  if (!silent || !state.modal) render();
}

function openPublicPanel(slug) {
  state.publicSlug = slug;
  const url = new URL(window.location.href);
  url.searchParams.set('painel', slug);
  window.history.replaceState({}, '', url.toString());
  loadPublicStatus(slug);
  startPolling();
}

function closePublicPanel() {
  state.publicSlug = null;
  state.publicData = null;
  const url = new URL(window.location.href);
  url.searchParams.delete('painel');
  window.history.replaceState({}, '', url.toString());
  if (state.user) {
    loadDashboard();
    startPolling();
  } else {
    stopPolling();
    apiRequest('/api/public/barbershops')
      .then((list) => {
        state.publicShops = list;
        render();
      })
      .catch(() => render());
  }
}

async function runShopAction(fn) {
  state.busy = true;
  state.error = null;
  render();
  try {
    const result = await fn();
    if (result && result.snapshot && result.summary) {
      state.snapshot = result.snapshot;
      state.ownerSummary = result.summary;
      state.tickOffsetSec = 0;
    } else if (result && result.chairs) {
      state.snapshot = result;
      state.tickOffsetSec = 0;
    }
  } catch (err) {
    state.error = err.message;
  } finally {
    state.busy = false;
    render();
  }
}

// --- RENDERERS ---

function renderAuthView() {
  const isLogin = state.authMode === 'login';
  return `
    <div class="auth-shell">
      <div class="auth-topbar">
        <div class="brand-row">
          <div class="brand-mark">BF</div>
          <div>
            <h1 class="brand-title">BarberFlow</h1>
            <div class="brand-sub">Gestão operacional e gerencial de barbearias</div>
          </div>
        </div>
        ${renderThemeToggleButton()}
      </div>

      <div class="auth-grid">
        <div class="auth-card">
          <div class="segmented">
            <button type="button" class="${isLogin ? 'active' : ''}" data-auth-mode="login">Entrar</button>
            <button type="button" class="${!isLogin ? 'active' : ''}" data-auth-mode="register">Cadastrar Barbearia</button>
          </div>

          ${state.error ? `<div class="alert-error" style="margin-bottom:14px"><span>${escapeHtml(state.error)}</span></div>` : ''}

          ${
            isLogin
              ? `<form id="login-form" class="form-stack">
                  <div class="field">
                    <label>E-mail do estabelecimento</label>
                    <input class="input" type="email" name="email" required placeholder="admin@suabarbearia.com" />
                  </div>
                  <div class="field">
                    <label>Senha</label>
                    <input class="input" type="password" name="password" required placeholder="••••••" />
                  </div>
                  <button class="btn btn-primary" type="submit" ${state.busy ? 'disabled' : ''}>
                    ${state.busy ? 'Entrando...' : 'Acessar Painel'}
                  </button>
                </form>`
              : `<form id="register-form" class="form-stack">
                  <div class="field">
                    <label>Nome da Barbearia *</label>
                    <input class="input" type="text" name="barbershopName" required placeholder="Ex: Barbearia Dom Pedro" />
                  </div>
                  <div class="form-grid-2">
                    <div class="field">
                      <label>Responsável *</label>
                      <input class="input" type="text" name="ownerName" required placeholder="João Silva" />
                    </div>
                    <div class="field">
                      <label>Cadeiras iniciais</label>
                      <input class="input" type="number" name="chairsCount" min="1" max="12" value="3" />
                    </div>
                  </div>
                  <div class="form-grid-2">
                    <div class="field">
                      <label>Telefone</label>
                      <input class="input" type="text" name="phone" placeholder="(11) 99999-9999" />
                    </div>
                    <div class="field">
                      <label>Endereço</label>
                      <input class="input" type="text" name="address" placeholder="Rua / Bairro" />
                    </div>
                  </div>
                  <div class="field">
                    <label>E-mail de acesso *</label>
                    <input class="input" type="email" name="email" required placeholder="admin@suabarbearia.com" />
                  </div>
                  <div class="form-grid-2">
                    <div class="field">
                      <label>Senha do terminal (mín. 6) *</label>
                      <input class="input" type="password" name="password" minlength="6" required placeholder="••••••" />
                    </div>
                    <div class="field">
                      <label>Senha do Dono (mín. 4) *</label>
                      <input class="input" type="password" name="ownerPassword" minlength="4" required placeholder="Ex: 9999" />
                    </div>
                  </div>
                  <button class="btn btn-primary" type="submit" ${state.busy ? 'disabled' : ''}>
                    ${state.busy ? 'Criando...' : 'Criar Conta'}
                  </button>
                </form>`
          }
        </div>

        <div class="auth-side">
          <div class="auth-card">
            <div class="section-label">Acesso rápido (demonstração)</div>
            <div class="demo-list">
              <button class="demo-card" data-demo-email="admin@navalhadeouro.com" data-demo-pass="123456">
                <strong>Barbearia Navalha de Ouro</strong>
                <span>Login: admin@navalhadeouro.com / 123456</span>
                <span style="margin-top:2px;color:var(--primary-text);">Senha do Dono: 9999</span>
              </button>
              <button class="demo-card" data-demo-email="admin@corteebrasa.com" data-demo-pass="123456">
                <strong>Studio Corte &amp; Brasa</strong>
                <span>Login: admin@corteebrasa.com / 123456</span>
                <span style="margin-top:2px;color:var(--primary-text);">Senha do Dono: 9999</span>
              </button>
            </div>
          </div>

          ${
            state.publicShops.length > 0
              ? `<div class="auth-card">
                  <div class="section-label">Painel Público / TV (disponibilidade ao vivo)</div>
                  <div class="pill-list">
                    ${state.publicShops
                      .map(
                        (s) => `
                      <button class="pill-btn" data-open-public="${escapeHtml(s.slug)}">
                        <span class="dot ${s.is_open ? 'dot-green' : 'dot-gray'}"></span>
                        ${escapeHtml(s.name)}
                      </button>`
                      )
                      .join('')}
                  </div>
                </div>`
              : ''
          }
        </div>
      </div>
    </div>
  `;
}

function renderPublicView() {
  if (!state.publicData) {
    return `<div class="public-shell"><p style="color:var(--muted)">Carregando painel ao vivo...</p></div>`;
  }

  const { barbershop, availability, chairs, waitlist_count } = state.publicData;
  const meta = statusMeta(availability.code);

  return `
    <div class="public-shell">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
        <div style="display:flex;align-items:center;gap:12px;">
          <button class="btn btn-secondary btn-sm" id="back-from-public">Voltar</button>
          <div>
            <h1 style="margin:0;font-size:22px;font-weight:800;">${escapeHtml(barbershop.name)}</h1>
            <div class="meta-sub">
              ${barbershop.address ? `${escapeHtml(barbershop.address)} • ` : ''}Horário: ${escapeHtml(barbershop.open_time)} às ${escapeHtml(barbershop.close_time)}
            </div>
          </div>
        </div>
        <div style="display:flex;gap:8px;">
          ${renderThemeToggleButton()}
          <button class="btn btn-secondary btn-sm" id="refresh-public">Atualizar</button>
        </div>
      </div>

      <div class="public-banner ${meta.cls}">
        <div>
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;">
            Status do Local
          </div>
          <div style="font-size:26px;font-weight:800;margin:4px 0;">
            ${escapeHtml(availability.label)}
          </div>
          <div style="font-size:14px;">
            ${
              availability.is_free_now
                ? 'Atendimento imediato disponível.'
                : availability.code === 'full'
                  ? `Todas as cadeiras ocupadas. Próxima liberação estimada em ~${availability.estimated_wait_minutes} min.`
                  : 'Confira abaixo a situação de cada cadeira.'
            }
          </div>
        </div>

        <div class="public-metrics">
          <div class="public-metric-box">
            <strong>${availability.free_chairs}</strong>
            <span>Livres</span>
          </div>
          <div class="public-metric-box">
            <strong>${availability.busy_chairs}</strong>
            <span>Em corte</span>
          </div>
          ${
            waitlist_count > 0
              ? `<div class="public-metric-box"><strong>${waitlist_count}</strong><span>Na fila</span></div>`
              : ''
          }
        </div>
      </div>

      <div class="public-chairs">
        ${chairs
          .map((c) => {
            const active = c.active_service;
            const liveRem = active ? active.remaining_seconds - state.tickOffsetSec : 0;
            const liveElap = active ? active.elapsed_seconds + state.tickOffsetSec : 0;
            const badge = chairBadge(c, liveRem < 0);
            const cardState =
              c.status === 'free'
                ? 'state-free'
                : c.status === 'busy'
                  ? liveRem < 0
                    ? 'state-overtime'
                    : 'state-busy'
                  : c.status === 'paused'
                    ? 'state-paused'
                    : '';
            return `
              <div class="chair-card ${cardState}">
                <div class="chair-head">
                  <div>
                    <span class="chair-tag">${escapeHtml(c.label)}</span>
                    <div class="chair-barber">${escapeHtml(c.barber_name)}</div>
                    ${c.barber_specialty ? `<div class="chair-spec">${escapeHtml(c.barber_specialty)}</div>` : ''}
                  </div>
                  <span class="status-pill ${badge.cls}">${badge.text}</span>
                </div>

                ${
                  c.status === 'busy' && active
                    ? `<div class="session-box">
                        <div style="font-size:12px;color:var(--muted);font-weight:600;">${escapeHtml(active.service_name)}</div>
                        <div class="timer-row" style="border-top:none;padding-top:0;">
                          <div>
                            <div class="timer-label">Decorrido</div>
                            <div class="timer-digits" data-elapsed-base="${active.elapsed_seconds}">${formatMmSs(liveElap)}</div>
                          </div>
                          <div style="text-align:right;">
                            <div class="timer-label">${liveRem >= 0 ? 'Previsão restante' : 'Excedido'}</div>
                            <div class="timer-digits" data-remaining-base="${active.remaining_seconds}" data-remaining-mode="public" style="color:${liveRem < 0 ? 'var(--danger-text)' : 'var(--busy-text)'}">${liveRem >= 0 ? `${Math.ceil(liveRem / 60)} min` : formatMmSs(liveRem)}</div>
                          </div>
                        </div>
                      </div>`
                    : c.status === 'free'
                      ? `<div class="session-box free-box" style="color:var(--free-text);font-size:13px;font-weight:600;">Cadeira livre para atendimento.</div>`
                      : `<div class="session-box" style="color:var(--muted);font-size:13px;">Barbeiro em intervalo no momento.</div>`
                }

                <div class="next-appt-box">
                  ${
                    c.next_appointment_time
                      ? `<span>Próximo horário: <strong>${formatTime(c.next_appointment_time.scheduled_at)}</strong> (${formatRelativeMinutes(c.next_appointment_time.minutes_until)})</span>`
                      : `<span style="color:var(--dim);">Sem agendamentos próximos.</span>`
                  }
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

function renderChairCard(chair) {
  const s = chair.active_session;
  const elapsedSec = s ? s.elapsed_seconds + state.tickOffsetSec : 0;
  const remainingSec = s ? s.remaining_seconds - state.tickOffsetSec : 0;
  const expectedSec = s ? s.expected_duration_minutes * 60 : 1;
  const progressPct = s ? Math.min(100, Math.round((elapsedSec / expectedSec) * 100)) : 0;
  const isOvertime = s ? remainingSec < 0 : false;
  const badge = chairBadge(chair, isOvertime);
  const nextAppt = chair.next_appointment;

  const cardStateCls =
    chair.status === 'busy'
      ? isOvertime
        ? 'state-overtime'
        : 'state-busy'
      : chair.status === 'free'
        ? 'state-free'
        : chair.status === 'paused'
          ? 'state-paused'
          : '';

  return `
    <div class="chair-card ${cardStateCls}">
      <div class="chair-head">
        <div>
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="chair-tag">${escapeHtml(chair.label)}</span>
            <span style="font-size:11px;color:var(--dim);">${chair.completed_today} hoje</span>
          </div>
          <div class="chair-barber">${escapeHtml(chair.barber_name)}</div>
          ${chair.barber_specialty ? `<div class="chair-spec">${escapeHtml(chair.barber_specialty)}</div>` : ''}
        </div>
        <div class="chair-actions-top">
          <span class="status-pill ${badge.cls}">${badge.text}</span>
          <div class="icon-row">
            <button class="link-btn" data-edit-chair="${chair.id}">Editar</button>
            ${
              chair.status !== 'busy'
                ? `<button class="link-btn danger" data-delete-chair="${chair.id}">Excluir</button>`
                : ''
            }
          </div>
        </div>
      </div>

      ${
        chair.status === 'busy' && s
          ? `<div class="session-box">
              <div style="display:flex;justify-content:space-between;gap:8px;">
                <div>
                  <div style="font-weight:700;font-size:15px;">${escapeHtml(s.client_name)}</div>
                  <div style="font-size:12px;color:var(--muted);margin-top:2px;">
                    ${escapeHtml(s.service_name)} (${s.expected_duration_minutes} min)
                  </div>
                </div>
                <div style="text-align:right;font-size:11px;color:var(--dim);">
                  Início<br /><strong style="color:var(--text);">${formatTime(s.started_at)}</strong>
                </div>
              </div>

              <div class="timer-row">
                <div>
                  <div class="timer-label">Decorrido</div>
                  <div class="timer-digits" data-elapsed-base="${s.elapsed_seconds}">${formatMmSs(elapsedSec)}</div>
                </div>
                <div style="text-align:right;">
                  <div class="timer-label">${isOvertime ? 'Excedido' : 'Restante'}</div>
                  <div class="timer-digits" data-remaining-base="${s.remaining_seconds}" style="color:${isOvertime ? 'var(--danger-text)' : 'var(--busy-text)'}">${formatMmSs(remainingSec)}</div>
                </div>
              </div>

              <div class="progress-track">
                <div class="progress-fill ${isOvertime ? 'overtime' : ''}" data-progress-elapsed="${s.elapsed_seconds}" data-progress-expected="${expectedSec}" style="width:${progressPct}%"></div>
              </div>

              <div style="display:flex;gap:8px;">
                <button class="btn btn-success btn-sm" style="flex:1;" data-finish-chair="${chair.id}" ${state.busy ? 'disabled' : ''}>
                  Finalizar
                </button>
                <button class="btn btn-secondary btn-sm" data-finish-pause-chair="${chair.id}" ${state.busy ? 'disabled' : ''}>
                  Finalizar + Pausa
                </button>
                <button class="btn btn-danger-ghost btn-sm" data-cancel-session="${chair.id}" ${state.busy ? 'disabled' : ''}>
                  Cancelar
                </button>
              </div>
            </div>`
          : chair.status === 'free'
            ? `<div class="session-box free-box">
                <div style="font-size:13px;color:var(--free-text);font-weight:600;">Pronta para atendimento</div>
                <div style="display:flex;gap:8px;">
                  <button class="btn btn-primary btn-sm" style="flex:1;" data-start-chair="${chair.id}" ${state.busy ? 'disabled' : ''}>
                    Iniciar atendimento
                  </button>
                  <button class="btn btn-secondary btn-sm" data-chair-status="${chair.id}:paused" ${state.busy ? 'disabled' : ''}>
                    Pausa
                  </button>
                </div>
              </div>`
            : `<div class="session-box">
                <div style="font-size:13px;color:var(--muted);">
                  ${chair.status === 'paused' ? 'Barbeiro em pausa.' : 'Cadeira indisponível.'}
                </div>
                <div style="display:flex;gap:8px;">
                  <button class="btn btn-success btn-sm" style="flex:1;" data-chair-status="${chair.id}:free" ${state.busy ? 'disabled' : ''}>
                    Liberar cadeira
                  </button>
                  ${
                    chair.status === 'paused'
                      ? `<button class="btn btn-secondary btn-sm" data-chair-status="${chair.id}:offline" ${state.busy ? 'disabled' : ''}>Indisponível</button>`
                      : ''
                  }
                </div>
              </div>`
      }

      <div class="next-appt-box ${nextAppt && nextAppt.has_overlap_risk ? 'overlap' : ''}">
        ${
          nextAppt
            ? `
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                <div>
                  <strong>Próximo: ${escapeHtml(nextAppt.client_name)}</strong>
                  <div style="color:var(--muted);margin-top:2px;">
                    ${formatTime(nextAppt.scheduled_at)} (${formatRelativeMinutes(nextAppt.minutes_until)}) • ${escapeHtml(nextAppt.service_name)}
                  </div>
                </div>
                ${nextAppt.status === 'arrived' ? `<span class="badge-arrived">Chegou</span>` : ''}
              </div>
              ${
                nextAppt.has_overlap_risk
                  ? `<div style="color:var(--danger-text);font-weight:600;">Atraso previsto sobre o próximo horário</div>`
                  : ''
              }
              ${
                chair.status === 'free'
                  ? `<button class="btn btn-secondary btn-xs" data-start-appt="${chair.id}:${nextAppt.id}" ${state.busy ? 'disabled' : ''}>
                      Chamar ${escapeHtml(nextAppt.client_name)}
                    </button>`
                  : ''
              }
            `
            : `<span style="color:var(--dim);">Sem agendamentos próximos nesta cadeira.</span>`
        }
      </div>
    </div>
  `;
}

function renderOwnerView() {
  if (!state.ownerUnlocked || !state.ownerSummary) {
    return `
      <div class="owner-lock-wrap">
        <div class="owner-lock-card">
          <div style="margin-bottom:14px;">
            <span class="status-pill status-paused" style="margin-bottom:8px;">Área restrita</span>
            <h2 style="margin:6px 0 4px;font-size:18px;font-weight:800;">Painel do Dono</h2>
            <p style="margin:0;font-size:13px;color:var(--muted);line-height:1.5;">
              Digite a senha do dono para acompanhar o progresso financeiro do dia, desempenho dos barbeiros e gerenciar cortes, valores e configurações.
            </p>
          </div>

          <form id="owner-unlock-form" class="form-stack">
            <div class="field">
              <label>Senha do Dono</label>
              <input class="input" type="password" name="ownerPassword" required autofocus placeholder="Digite a senha gerencial" />
            </div>
            <button class="btn btn-primary" type="submit" ${state.busy ? 'disabled' : ''}>
              ${state.busy ? 'Verificando...' : 'Desbloquear Painel do Dono'}
            </button>
          </form>
        </div>
      </div>
    `;
  }

  const s = state.ownerSummary;
  const f = s.financials;
  const barbershop = s.barbershop;

  return `
    <div style="display:flex;flex-direction:column;gap:20px;">
      <div class="owner-banner">
        <div>
          <strong style="font-size:15px;color:var(--primary-text);">Visão do Dono — Progresso do Dia</strong>
          <div style="font-size:12px;color:var(--muted);margin-top:2px;">
            Acompanhamento remoto de faturamento, produtividade e controle de cortes e preços.
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm" id="refresh-owner">Atualizar dados</button>
          <button type="button" class="btn btn-secondary btn-sm" id="lock-owner">Bloquear área do dono</button>
        </div>
      </div>

      <!-- Owner Financial & Daily Progress KPIs -->
      <section class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Faturamento realizado hoje</div>
          <div class="kpi-value" style="color:var(--free-text);">${formatCurrency(f.revenue_today_cents)}</div>
          <div class="kpi-sub">${f.completed_today} atendimento(s) finalizado(s)</div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label">Previsão total do dia</div>
          <div class="kpi-value" style="color:var(--primary-text);">${formatCurrency(f.projected_total_cents)}</div>
          <div class="kpi-sub">
            +${formatCurrency(f.in_progress_revenue_cents)} em corte • +${formatCurrency(f.projected_appointments_cents)} agendados
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label">Ticket médio / Duração média</div>
          <div class="kpi-value">${formatCurrency(f.avg_ticket_cents)}</div>
          <div class="kpi-sub">${f.avg_service_minutes > 0 ? `Média de ${f.avg_service_minutes} min por atendimento` : 'Sem atendimentos concluídos'}</div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label">Movimento atual no local</div>
          <div class="kpi-value">${s.availability.occupancy_percent}% ocupado</div>
          <div class="kpi-sub">${s.availability.free_chairs} livre(s) • ${s.availability.busy_chairs} em atendimento</div>
        </div>
      </section>

      <!-- Barber Performance + Services & Pricing -->
      <div class="two-col-panel">
        <div class="panel-card">
          <div class="panel-head">
            <h2>Progresso por barbeiro hoje</h2>
            <span class="count-chip">${s.barber_performance.length}</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${s.barber_performance
              .map(
                (b) => `
              <div class="perf-row">
                <div>
                  <strong style="font-size:14px;">${escapeHtml(b.barber_name)}</strong>
                  <div style="font-size:12px;color:var(--muted);">
                    ${escapeHtml(b.chair_label)} • ${b.completed_today} atendimento(s)${b.avg_minutes > 0 ? ` • média ${b.avg_minutes} min` : ''}
                  </div>
                </div>
                <div style="text-align:right;">
                  <strong style="font-size:15px;color:var(--free-text);">${formatCurrency(b.revenue_today_cents)}</strong>
                  <div style="font-size:11px;color:var(--dim);">
                    ${b.status === 'busy' ? 'Em corte' : b.status === 'free' ? 'Livre' : b.status === 'paused' ? 'Em pausa' : 'Offline'}
                  </div>
                </div>
              </div>`
              )
              .join('')}
          </div>

          ${
            s.top_services_today.length > 0
              ? `<div style="border-top:1px solid var(--border);padding-top:12px;">
                  <div class="section-label">Serviços mais realizados hoje</div>
                  <div style="display:flex;flex-direction:column;gap:6px;">
                    ${s.top_services_today
                      .map(
                        (ts) => `
                      <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted);">
                        <span>${escapeHtml(ts.name)} (${ts.count}x)</span>
                        <strong style="color:var(--text);">${formatCurrency(ts.revenue_cents)}</strong>
                      </div>`
                      )
                      .join('')}
                  </div>
                </div>`
              : ''
          }
        </div>

        <div class="panel-card">
          <div class="panel-head">
            <h2>Cortes e valores (protegido)</h2>
            <span class="count-chip">${s.services.length}</span>
          </div>
          <form id="service-form" class="form-stack" style="gap:10px;">
            <div class="form-grid-2">
              <input class="input" type="text" name="name" required placeholder="Nome do novo corte / serviço" />
              <div class="form-grid-2" style="gap:8px;">
                <input class="input" type="number" name="durationMinutes" min="5" value="30" required title="Duração em minutos" />
                <input class="input" type="text" name="priceReais" value="50,00" required title="Valor em R$" />
              </div>
            </div>
            <button class="btn btn-primary btn-sm" type="submit" ${state.busy ? 'disabled' : ''}>+ Cadastrar corte / valor</button>
          </form>

          <div style="display:flex;flex-direction:column;gap:8px;max-height:320px;overflow-y:auto;">
            ${s.services
              .map(
                (svc) => `
              <div class="perf-row">
                <div>
                  <strong style="font-size:13px;">${escapeHtml(svc.name)}</strong>
                  <div style="font-size:12px;color:var(--muted);">${svc.duration_minutes} min • <strong style="color:var(--text);">${formatCurrency(svc.price_cents)}</strong></div>
                </div>
                <div style="display:flex;gap:6px;">
                  <button class="btn btn-secondary btn-xs" data-edit-service="${svc.id}">Editar</button>
                  <button class="btn btn-danger-ghost btn-xs" data-delete-service="${svc.id}">Remover</button>
                </div>
              </div>`
              )
              .join('')}
          </div>
        </div>
      </div>

      <!-- History + Settings / Owner Password -->
      <div class="two-col-panel">
        <div class="panel-card">
          <div class="panel-head">
            <h2>Histórico de cortes concluídos hoje</h2>
            <span class="count-chip">${s.completed_sessions_today.length}</span>
          </div>
          ${
            s.completed_sessions_today.length === 0
              ? `<p style="font-size:13px;color:var(--dim);text-align:center;">Nenhum atendimento concluído hoje ainda.</p>`
              : `<div class="scroll-list">
                  ${s.completed_sessions_today
                    .map((sess) => {
                      const actualMin = Math.max(1, Math.round(sess.actual_duration_seconds / 60));
                      return `
                        <div class="perf-row" style="font-size:13px;">
                          <div>
                            <strong>${escapeHtml(sess.client_name)}</strong>
                            <div style="font-size:12px;color:var(--muted);">${escapeHtml(sess.service_name)} • ${escapeHtml(sess.barber_name)} (${formatTime(sess.ended_at)})</div>
                          </div>
                          <div style="text-align:right;">
                            <strong style="color:var(--free-text);">${formatCurrency(sess.price_cents)}</strong>
                            <div style="font-size:11px;color:var(--muted);">Real: ${actualMin} min (prev. ${sess.expected_duration_minutes} min)</div>
                          </div>
                        </div>`;
                    })
                    .join('')}
                </div>`
          }
        </div>

        <div class="panel-card">
          <div class="panel-head"><h2>Dados do estabelecimento e senha do dono</h2></div>
          <div style="font-size:12px;color:var(--muted);">
            Link do Painel TV / Público: <code>?painel=${escapeHtml(barbershop.slug)}</code>
          </div>
          ${state.savedMsg ? `<div class="alert-success">${escapeHtml(state.savedMsg)}</div>` : ''}
          <form id="settings-form" class="form-stack">
            <div class="field">
              <label>Nome da Barbearia</label>
              <input class="input" type="text" name="name" required value="${escapeHtml(barbershop.name)}" />
            </div>
            <div class="form-grid-2">
              <div class="field">
                <label>Telefone</label>
                <input class="input" type="text" name="phone" value="${escapeHtml(barbershop.phone)}" />
              </div>
              <div class="field">
                <label>Endereço</label>
                <input class="input" type="text" name="address" value="${escapeHtml(barbershop.address)}" />
              </div>
            </div>
            <div class="form-grid-2">
              <div class="field">
                <label>Abertura</label>
                <input class="input" type="time" name="open_time" value="${escapeHtml(barbershop.open_time)}" />
              </div>
              <div class="field">
                <label>Fechamento</label>
                <input class="input" type="time" name="close_time" value="${escapeHtml(barbershop.close_time)}" />
              </div>
            </div>
            <div>
              <button class="btn btn-primary btn-sm" type="submit" ${state.busy ? 'disabled' : ''}>Salvar dados</button>
            </div>
          </form>

          <div style="border-top:1px solid var(--border);padding-top:14px;margin-top:4px;">
            <div class="section-label">Alterar senha do dono</div>
            ${state.pinMsg ? `<div class="alert-success" style="margin-bottom:10px;">${escapeHtml(state.pinMsg)}</div>` : ''}
            <form id="change-owner-pin-form" class="form-grid-2">
              <input class="input" type="password" name="currentPassword" required placeholder="Senha atual do dono" />
              <input class="input" type="password" name="newPassword" minlength="4" required placeholder="Nova senha (mín. 4)" />
              <div style="grid-column:span 2;">
                <button class="btn btn-secondary btn-sm" type="submit" ${state.busy ? 'disabled' : ''}>Atualizar senha do dono</button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderDashboardView() {
  const snap = state.snapshot;
  if (!snap) {
    return `<div class="container" style="padding:48px 20px;color:var(--muted);">Carregando operação...</div>`;
  }

  const { barbershop, availability, kpis, chairs, services, upcoming_appointments, waitlist } = snap;
  const meta = statusMeta(availability.code);
  const chairMap = new Map(chairs.map((c) => [c.id, c]));
  const freeChairs = chairs.filter((c) => c.status === 'free');

  return `
    <header class="topbar">
      <div class="container topbar-inner">
        <div>
          <div class="shop-title-row">
            <h1>${escapeHtml(barbershop.name)}</h1>
            <span class="status-pill ${meta.cls}">
              <span class="dot ${meta.dot}"></span>
              ${escapeHtml(availability.label)}
            </span>
          </div>
          <div class="meta-sub">
            Operador: ${escapeHtml(state.user.name)} • Horário: ${escapeHtml(barbershop.open_time)} às ${escapeHtml(barbershop.close_time)}
          </div>
        </div>

        <div class="topbar-actions">
          ${renderThemeToggleButton()}
          <button class="btn btn-secondary btn-sm" id="toggle-shop-open" ${state.busy ? 'disabled' : ''}>
            <span class="dot ${barbershop.is_open ? 'dot-green' : 'dot-rose'}"></span>
            ${barbershop.is_open ? 'Loja aberta' : 'Loja fechada'}
          </button>
          <button class="btn btn-secondary btn-sm" data-open-public="${escapeHtml(barbershop.slug)}">
            Painel TV
          </button>
          <button class="btn btn-secondary btn-sm" id="logout-btn">Sair</button>
        </div>
      </div>
    </header>

    <div class="container main-content">
      ${
        state.error
          ? `<div class="alert-error">
              <span>${escapeHtml(state.error)}</span>
              <button class="btn btn-xs btn-secondary" id="dismiss-error">Fechar</button>
            </div>`
          : ''
      }

      ${
        state.activeTab === 'live'
          ? `<section class="kpi-grid">
              <div class="kpi-card">
                <div class="kpi-label">Cadeiras livres</div>
                <div class="kpi-value" style="color:${availability.free_chairs > 0 ? 'var(--free-text)' : 'var(--danger-text)'}">
                  ${availability.free_chairs} de ${availability.total_chairs}
                </div>
                <div class="kpi-sub">
                  ${availability.busy_chairs} em atendimento • ${
                    availability.estimated_wait_minutes > 0
                      ? `Espera ~${availability.estimated_wait_minutes} min`
                      : 'Atendimento imediato'
                  }
                </div>
              </div>

              <div class="kpi-card">
                <div class="kpi-label">Agendamentos (próx. 2h)</div>
                <div class="kpi-value">${kpis.upcoming_next_2h}</div>
                <div class="kpi-sub">
                  ${
                    upcoming_appointments[0]
                      ? `Próximo: ${formatTime(upcoming_appointments[0].scheduled_at)} (${escapeHtml(upcoming_appointments[0].client_name)})`
                      : 'Nenhum próximo'
                  }
                </div>
              </div>

              <div class="kpi-card">
                <div class="kpi-label">Tempo médio / Atendidos</div>
                <div class="kpi-value">${kpis.avg_service_minutes > 0 ? `${kpis.avg_service_minutes} min` : '—'}</div>
                <div class="kpi-sub">${kpis.completed_today} atendimento(s) hoje</div>
              </div>

              <div class="kpi-card">
                <div class="kpi-label">Fila de espera</div>
                <div class="kpi-value">${kpis.waitlist_count}</div>
                <div class="kpi-sub">${kpis.waitlist_count === 0 ? 'Sem espera presencial' : 'Aguardando cadeira livre'}</div>
              </div>
            </section>`
          : ''
      }

      <div class="tabs-bar">
        <div class="tabs-group">
          <button class="tab-btn ${state.activeTab === 'live' ? 'active' : ''}" data-tab="live">Operação ao vivo</button>
          <button class="tab-btn ${state.activeTab === 'owner' ? 'active' : ''}" data-tab="owner">
            Painel do Dono (${state.ownerUnlocked ? 'Desbloqueado' : 'Com senha'})
          </button>
        </div>
        ${
          state.activeTab === 'live'
            ? `<div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-secondary btn-sm" id="btn-new-chair">+ Nova cadeira</button>
                <button class="btn btn-primary btn-sm" id="btn-new-appt">+ Novo agendamento</button>
              </div>`
            : ''
        }
      </div>

      ${
        state.activeTab === 'live'
          ? `<div class="workspace-grid">
              <div>
                ${
                  chairs.length === 0
                    ? `<div class="panel-card" style="text-align:center;padding:32px;">
                        <span style="color:var(--muted);">Nenhuma cadeira cadastrada ainda.</span>
                        <div><button class="btn btn-primary btn-sm" id="btn-first-chair">Adicionar primeira cadeira</button></div>
                      </div>`
                    : `<div class="chairs-grid">${chairs.map(renderChairCard).join('')}</div>`
                }
              </div>

              <div class="side-stack">
                <div class="panel-card">
                  <div class="panel-head">
                    <h2>Próximos agendamentos</h2>
                    <span class="count-chip">${upcoming_appointments.length}</span>
                  </div>
                  ${
                    upcoming_appointments.length === 0
                      ? `<p style="font-size:12px;color:var(--dim);text-align:center;margin:8px 0;">Nenhum agendamento pendente.</p>`
                      : `<div class="scroll-list">
                          ${upcoming_appointments
                            .map((appt) => {
                              const assignedChair = appt.chair_id ? chairMap.get(appt.chair_id) : null;
                              const minutesUntil = Math.round(
                                (new Date(appt.scheduled_at).getTime() - Date.now()) / 60000
                              );
                              const targetChair =
                                assignedChair && assignedChair.status === 'free'
                                  ? assignedChair
                                  : !assignedChair && freeChairs[0]
                                    ? freeChairs[0]
                                    : null;
                              return `
                                <div class="appt-item ${minutesUntil <= 20 ? 'soon' : ''}">
                                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                                    <div>
                                      <div>
                                        <span class="appt-time">${formatTime(appt.scheduled_at)}</span>
                                        <span style="font-size:11px;color:var(--dim);"> (${formatRelativeMinutes(minutesUntil)})</span>
                                      </div>
                                      <div style="font-weight:700;font-size:14px;margin-top:2px;">${escapeHtml(appt.client_name)}</div>
                                      <div style="font-size:12px;color:var(--muted);">
                                        ${escapeHtml(appt.service_name)} • ${
                                          assignedChair
                                            ? `${escapeHtml(assignedChair.label)} (${escapeHtml(assignedChair.barber_name)})`
                                            : 'Qualquer barbeiro'
                                        }
                                      </div>
                                      ${appt.notes ? `<div style="font-size:11px;color:var(--dim);margin-top:3px;">Obs.: ${escapeHtml(appt.notes)}</div>` : ''}
                                    </div>
                                    ${appt.status === 'arrived' ? `<span class="badge-arrived">Chegou</span>` : ''}
                                  </div>

                                  <div style="display:flex;flex-wrap:wrap;gap:6px;">
                                    ${
                                      targetChair
                                        ? `<button class="btn btn-primary btn-xs" style="flex:1;" data-start-appt="${targetChair.id}:${appt.id}" ${state.busy ? 'disabled' : ''}>
                                            Iniciar (${escapeHtml(targetChair.label)})
                                          </button>`
                                        : ''
                                    }
                                    ${
                                      appt.status === 'scheduled'
                                        ? `<button class="btn btn-secondary btn-xs" data-appt-status="${appt.id}:arrived" ${state.busy ? 'disabled' : ''}>Chegou</button>`
                                        : ''
                                    }
                                    <button class="btn btn-danger-ghost btn-xs" data-appt-status="${appt.id}:cancelled" ${state.busy ? 'disabled' : ''}>Cancelar</button>
                                  </div>
                                </div>
                              `;
                            })
                            .join('')}
                        </div>`
                  }
                </div>

                <div class="panel-card">
                  <div class="panel-head">
                    <h2>Fila de espera</h2>
                    <span class="count-chip">${waitlist.length}</span>
                  </div>
                  <form id="waitlist-form" class="form-stack" style="gap:8px;">
                    <div style="display:flex;gap:8px;">
                      <input class="input" type="text" name="clientName" required placeholder="Nome do cliente" />
                      <button class="btn btn-secondary btn-sm" type="submit" ${state.busy ? 'disabled' : ''}>Adicionar</button>
                    </div>
                    <div class="form-grid-2" style="gap:8px;">
                      <input class="input" type="text" name="clientPhone" placeholder="Telefone (opcional)" />
                      <select class="select" name="serviceId">
                        ${services.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('')}
                      </select>
                    </div>
                  </form>

                  ${
                    waitlist.length > 0
                      ? `<div style="display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--border);padding-top:10px;">
                          ${waitlist
                            .map(
                              (w, i) => `
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:9px 10px;border-radius:10px;background:var(--surface-2);border:1px solid var(--border-soft);font-size:12px;">
                              <div>
                                <strong>#${i + 1} ${escapeHtml(w.client_name)}</strong>
                                <div style="color:var(--muted);">${escapeHtml(w.service_name)} (${w.duration_minutes} min)</div>
                              </div>
                              <div style="display:flex;gap:6px;">
                                ${
                                  freeChairs[0]
                                    ? `<button class="btn btn-success btn-xs" data-call-waitlist="${freeChairs[0].id}:${w.id}" ${state.busy ? 'disabled' : ''}>Chamar</button>`
                                    : ''
                                }
                                <button class="btn btn-danger-ghost btn-xs" data-cancel-waitlist="${w.id}" ${state.busy ? 'disabled' : ''}>Remover</button>
                              </div>
                            </div>`
                            )
                            .join('')}
                        </div>`
                      : ''
                  }
                </div>
              </div>
            </div>`
          : renderOwnerView()
      }
    </div>

    ${renderModal()}
  `;
}

function renderModal() {
  if (!state.modal || !state.snapshot) return '';
  const { services, upcoming_appointments, waitlist, chairs } = state.snapshot;

  if (state.modal.type === 'start') {
    const chair = state.modal.chair;
    const source = state.modal.source || 'walkin';
    const nextAppt = chair.next_appointment;
    const defaultSvc = services[0];
    const conflict =
      source === 'walkin' &&
      nextAppt &&
      defaultSvc &&
      nextAppt.minutes_until > 0 &&
      defaultSvc.duration_minutes > nextAppt.minutes_until;

    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box">
          <div class="modal-header">
            <h3>Iniciar atendimento — ${escapeHtml(chair.label)} (${escapeHtml(chair.barber_name)})</h3>
            <button class="btn btn-xs btn-secondary" id="close-modal">Fechar</button>
          </div>
          <div class="modal-body">
            <div class="segmented three">
              <button type="button" class="${source === 'walkin' ? 'active' : ''}" data-start-source="walkin">Avulso</button>
              <button type="button" class="${source === 'appointment' ? 'active' : ''}" data-start-source="appointment" ${upcoming_appointments.length === 0 ? 'disabled' : ''}>
                Agendado (${upcoming_appointments.length})
              </button>
              <button type="button" class="${source === 'waitlist' ? 'active' : ''}" data-start-source="waitlist" ${waitlist.length === 0 ? 'disabled' : ''}>
                Fila (${waitlist.length})
              </button>
            </div>

            <form id="start-session-form" class="form-stack">
              <input type="hidden" name="chairId" value="${chair.id}" />
              <input type="hidden" name="source" value="${source}" />

              ${
                source === 'walkin'
                  ? `<div class="field">
                      <label>Nome do cliente</label>
                      <input class="input" type="text" name="clientName" placeholder="Ex: João Pedro (ou deixe vazio)" />
                    </div>
                    <div class="field">
                      <label>Serviço</label>
                      <select class="select" name="serviceId">
                        ${services.map((s) => `<option value="${s.id}">${escapeHtml(s.name)} — ${s.duration_minutes} min</option>`).join('')}
                      </select>
                    </div>
                    ${
                      conflict
                        ? `<div class="alert-warn">
                            Atenção: esta cadeira tem agendamento de <strong>${escapeHtml(nextAppt.client_name)}</strong> às <strong>${formatTime(nextAppt.scheduled_at)}</strong> (${formatRelativeMinutes(nextAppt.minutes_until)}).
                          </div>`
                        : ''
                    }`
                  : source === 'appointment'
                    ? `<div class="field">
                        <label>Selecione o agendamento</label>
                        <select class="select" name="appointmentId">
                          ${upcoming_appointments
                            .map(
                              (a) =>
                                `<option value="${a.id}" ${nextAppt && nextAppt.id === a.id ? 'selected' : ''}>${formatTime(a.scheduled_at)} — ${escapeHtml(a.client_name)} (${escapeHtml(a.service_name)})</option>`
                            )
                            .join('')}
                        </select>
                      </div>`
                    : `<div class="field">
                        <label>Selecione da fila de espera</label>
                        <select class="select" name="waitlistId">
                          ${waitlist.map((w) => `<option value="${w.id}">${escapeHtml(w.client_name)} — ${escapeHtml(w.service_name)}</option>`).join('')}
                        </select>
                      </div>`
              }

              <div style="display:flex;justify-content:flex-end;gap:8px;padding-top:6px;">
                <button type="button" class="btn btn-secondary" id="cancel-modal">Cancelar</button>
                <button type="submit" class="btn btn-primary" ${state.busy ? 'disabled' : ''}>Iniciar cronômetro</button>
              </div>
            </form>
          </div>
        </div>
      </div>
    `;
  }

  if (state.modal.type === 'chair') {
    const chair = state.modal.chair;
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box">
          <div class="modal-header">
            <h3>${chair ? `Editar ${escapeHtml(chair.label)}` : 'Nova cadeira / barbeiro'}</h3>
            <button class="btn btn-xs btn-secondary" id="close-modal">Fechar</button>
          </div>
          <div class="modal-body">
            <form id="chair-form" class="form-stack">
              ${chair ? `<input type="hidden" name="chairId" value="${chair.id}" />` : ''}
              <div class="form-grid-2">
                <div class="field">
                  <label>Identificação da cadeira</label>
                  <input class="input" type="text" name="label" value="${escapeHtml(chair?.label || '')}" placeholder="Ex: Cadeira 04" />
                </div>
                <div class="field">
                  <label>Número / Ordem</label>
                  <input class="input" type="number" name="number" min="1" value="${chair?.number || ''}" placeholder="Auto" />
                </div>
              </div>
              <div class="field">
                <label>Nome do barbeiro *</label>
                <input class="input" type="text" name="barberName" required value="${escapeHtml(chair?.barber_name || '')}" placeholder="Ex: Marcos Vinícius" />
              </div>
              <div class="field">
                <label>Especialidade (opcional)</label>
                <input class="input" type="text" name="barberSpecialty" value="${escapeHtml(chair?.barber_specialty || '')}" placeholder="Ex: Degradê e Navalha" />
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px;padding-top:6px;">
                <button type="button" class="btn btn-secondary" id="cancel-modal">Cancelar</button>
                <button type="submit" class="btn btn-primary" ${state.busy ? 'disabled' : ''}>Salvar cadeira</button>
              </div>
            </form>
          </div>
        </div>
      </div>
    `;
  }

  if (state.modal.type === 'service') {
    const svc = state.modal.service;
    const priceFormatted = (svc.price_cents / 100).toFixed(2).replace('.', ',');
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box">
          <div class="modal-header">
            <h3>Editar corte e valor</h3>
            <button class="btn btn-xs btn-secondary" id="close-modal">Fechar</button>
          </div>
          <div class="modal-body">
            <form id="edit-service-form" class="form-stack">
              <input type="hidden" name="serviceId" value="${svc.id}" />
              <div class="field">
                <label>Nome do corte / serviço *</label>
                <input class="input" type="text" name="name" required value="${escapeHtml(svc.name)}" />
              </div>
              <div class="form-grid-2">
                <div class="field">
                  <label>Duração (minutos) *</label>
                  <input class="input" type="number" name="durationMinutes" min="5" required value="${svc.duration_minutes}" />
                </div>
                <div class="field">
                  <label>Valor (R$) *</label>
                  <input class="input" type="text" name="priceReais" required value="${priceFormatted}" />
                </div>
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px;padding-top:6px;">
                <button type="button" class="btn btn-secondary" id="cancel-modal">Cancelar</button>
                <button type="submit" class="btn btn-primary" ${state.busy ? 'disabled' : ''}>Salvar alterações</button>
              </div>
            </form>
          </div>
        </div>
      </div>
    `;
  }

  if (state.modal.type === 'appointment') {
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box">
          <div class="modal-header">
            <h3>Novo agendamento</h3>
            <button class="btn btn-xs btn-secondary" id="close-modal">Fechar</button>
          </div>
          <div class="modal-body">
            <form id="appointment-form" class="form-stack">
              <div class="form-grid-2">
                <div class="field">
                  <label>Nome do cliente *</label>
                  <input class="input" type="text" name="clientName" required placeholder="Lucas Pereira" />
                </div>
                <div class="field">
                  <label>WhatsApp / Telefone</label>
                  <input class="input" type="text" name="clientPhone" placeholder="(11) 99999-9999" />
                </div>
              </div>
              <div class="form-grid-2">
                <div class="field">
                  <label>Serviço</label>
                  <select class="select" name="serviceId">
                    ${services.map((s) => `<option value="${s.id}">${escapeHtml(s.name)} (${s.duration_minutes} min)</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label>Cadeira / Barbeiro</label>
                  <select class="select" name="chairId">
                    <option value="">Qualquer cadeira disponível</option>
                    ${chairs.map((c) => `<option value="${c.id}">${escapeHtml(c.label)} — ${escapeHtml(c.barber_name)}</option>`).join('')}
                  </select>
                </div>
              </div>
              <div class="field">
                <label>Data e horário *</label>
                <input class="input" type="datetime-local" name="scheduledAt" required value="${defaultDateTimeLocal()}" />
              </div>
              <div class="field">
                <label>Observações (opcional)</label>
                <input class="input" type="text" name="notes" placeholder="Ex: Prefere máquina 1..." />
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px;padding-top:6px;">
                <button type="button" class="btn btn-secondary" id="cancel-modal">Cancelar</button>
                <button type="submit" class="btn btn-primary" ${state.busy ? 'disabled' : ''}>Confirmar agendamento</button>
              </div>
            </form>
          </div>
        </div>
      </div>
    `;
  }

  return '';
}

function render() {
  if (state.publicSlug) {
    appRoot.innerHTML = renderPublicView();
  } else if (state.checkingAuth) {
    appRoot.innerHTML = `<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;color:var(--muted);">Verificando sessão...</div>`;
  } else if (!state.user || !state.barbershop) {
    appRoot.innerHTML = renderAuthView();
  } else {
    appRoot.innerHTML = renderDashboardView();
  }
  bindEvents();
}

function bindEvents() {
  document.getElementById('toggle-theme')?.addEventListener('click', () => {
    state.theme = state.theme === 'light' ? 'dark' : 'light';
    applyTheme(state.theme);
    render();
  });

  document.querySelectorAll('[data-auth-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.authMode = btn.getAttribute('data-auth-mode');
      state.error = null;
      render();
    });
  });

  document.querySelectorAll('[data-demo-email]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const email = btn.getAttribute('data-demo-email');
      const password = btn.getAttribute('data-demo-pass');
      state.busy = true;
      state.error = null;
      render();
      try {
        const res = await apiRequest('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        state.user = res.user;
        state.barbershop = res.barbershop;
        state.ownerUnlocked = false;
        state.ownerSummary = null;
        state.activeTab = 'live';
        await loadDashboard();
        startPolling();
      } catch (err) {
        state.error = err.message;
      } finally {
        state.busy = false;
        render();
      }
    });
  });

  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(loginForm);
      state.busy = true;
      state.error = null;
      render();
      try {
        const res = await apiRequest('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email: fd.get('email'), password: fd.get('password') }),
        });
        state.user = res.user;
        state.barbershop = res.barbershop;
        state.ownerUnlocked = false;
        state.ownerSummary = null;
        state.activeTab = 'live';
        await loadDashboard();
        startPolling();
      } catch (err) {
        state.error = err.message;
      } finally {
        state.busy = false;
        render();
      }
    });
  }

  const regForm = document.getElementById('register-form');
  if (regForm) {
    regForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(regForm);
      state.busy = true;
      state.error = null;
      render();
      try {
        const res = await apiRequest('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            barbershopName: fd.get('barbershopName'),
            ownerName: fd.get('ownerName'),
            chairsCount: Number(fd.get('chairsCount')) || 3,
            phone: fd.get('phone'),
            address: fd.get('address'),
            email: fd.get('email'),
            password: fd.get('password'),
            ownerPassword: fd.get('ownerPassword'),
          }),
        });
        state.user = res.user;
        state.barbershop = res.barbershop;
        state.ownerUnlocked = false;
        state.ownerSummary = null;
        state.activeTab = 'live';
        await loadDashboard();
        startPolling();
      } catch (err) {
        state.error = err.message;
      } finally {
        state.busy = false;
        render();
      }
    });
  }

  document.querySelectorAll('[data-open-public]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openPublicPanel(btn.getAttribute('data-open-public'));
    });
  });

  document.getElementById('back-from-public')?.addEventListener('click', closePublicPanel);
  document.getElementById('refresh-public')?.addEventListener('click', () => {
    if (state.publicSlug) loadPublicStatus(state.publicSlug);
  });

  document.getElementById('logout-btn')?.addEventListener('click', async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    stopPolling();
    state.user = null;
    state.barbershop = null;
    state.snapshot = null;
    state.ownerUnlocked = false;
    state.ownerSummary = null;
    state.publicShops = await apiRequest('/api/public/barbershops').catch(() => []);
    render();
  });

  document.getElementById('toggle-shop-open')?.addEventListener('click', () => {
    const isOpen = Boolean(state.snapshot?.barbershop.is_open);
    runShopAction(() =>
      apiRequest('/api/shop/open-status', {
        method: 'PATCH',
        body: JSON.stringify({ is_open: !isOpen }),
      })
    );
  });

  document.getElementById('dismiss-error')?.addEventListener('click', () => {
    state.error = null;
    render();
  });

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextTab = btn.getAttribute('data-tab');
      state.activeTab = nextTab;
      state.error = null;
      if (nextTab === 'owner' && state.ownerUnlocked && !state.ownerSummary) {
        await loadOwnerSummary(true);
      }
      render();
    });
  });

  // Owner unlock / lock / refresh / change pin
  document.getElementById('owner-unlock-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    state.busy = true;
    state.error = null;
    render();
    try {
      const res = await apiRequest('/api/shop/owner/unlock', {
        method: 'POST',
        body: JSON.stringify({ ownerPassword: fd.get('ownerPassword') }),
      });
      state.ownerUnlocked = Boolean(res.owner_unlocked);
      state.ownerSummary = res.summary;
    } catch (err) {
      state.error = err.message;
    } finally {
      state.busy = false;
      render();
    }
  });

  document.getElementById('lock-owner')?.addEventListener('click', async () => {
    await apiRequest('/api/shop/owner/lock', { method: 'POST' }).catch(() => {});
    state.ownerUnlocked = false;
    state.ownerSummary = null;
    state.activeTab = 'live';
    render();
  });

  document.getElementById('refresh-owner')?.addEventListener('click', () => {
    loadOwnerSummary();
  });

  document.getElementById('change-owner-pin-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    state.busy = true;
    state.error = null;
    render();
    try {
      await apiRequest('/api/shop/owner/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: fd.get('currentPassword'),
          newPassword: fd.get('newPassword'),
        }),
      });
      state.pinMsg = 'Senha do dono atualizada com sucesso!';
      e.target.reset();
      setTimeout(() => {
        state.pinMsg = null;
        render();
      }, 3000);
    } catch (err) {
      state.error = err.message;
    } finally {
      state.busy = false;
      render();
    }
  });

  document.getElementById('btn-new-chair')?.addEventListener('click', () => {
    state.modal = { type: 'chair', chair: null };
    render();
  });
  document.getElementById('btn-first-chair')?.addEventListener('click', () => {
    state.modal = { type: 'chair', chair: null };
    render();
  });
  document.getElementById('btn-new-appt')?.addEventListener('click', () => {
    state.modal = { type: 'appointment' };
    render();
  });

  document.querySelectorAll('[data-edit-chair]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-edit-chair');
      const chair = state.snapshot?.chairs.find((c) => c.id === id) || null;
      state.modal = { type: 'chair', chair };
      render();
    });
  });

  document.querySelectorAll('[data-delete-chair]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-delete-chair');
      runShopAction(async () => (await apiRequest(`/api/shop/chairs/${id}`, { method: 'DELETE' })).snapshot);
    });
  });

  document.querySelectorAll('[data-start-chair]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-start-chair');
      const chair = state.snapshot?.chairs.find((c) => c.id === id);
      if (chair) {
        state.modal = { type: 'start', chair, source: 'walkin' };
        render();
      }
    });
  });

  document.querySelectorAll('[data-finish-chair]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-finish-chair');
      runShopAction(async () =>
        (await apiRequest(`/api/shop/chairs/${id}/finish`, { method: 'POST', body: JSON.stringify({ pauseAfter: false }) })).snapshot
      );
    });
  });

  document.querySelectorAll('[data-finish-pause-chair]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-finish-pause-chair');
      runShopAction(async () =>
        (await apiRequest(`/api/shop/chairs/${id}/finish`, { method: 'POST', body: JSON.stringify({ pauseAfter: true }) })).snapshot
      );
    });
  });

  document.querySelectorAll('[data-cancel-session]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-cancel-session');
      runShopAction(async () =>
        (await apiRequest(`/api/shop/chairs/${id}/cancel-session`, { method: 'POST' })).snapshot
      );
    });
  });

  document.querySelectorAll('[data-chair-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [id, status] = btn.getAttribute('data-chair-status').split(':');
      runShopAction(async () =>
        (await apiRequest(`/api/shop/chairs/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) })).snapshot
      );
    });
  });

  document.querySelectorAll('[data-start-appt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [chairId, appointmentId] = btn.getAttribute('data-start-appt').split(':');
      runShopAction(async () =>
        (await apiRequest(`/api/shop/chairs/${chairId}/start`, {
          method: 'POST',
          body: JSON.stringify({ appointmentId }),
        })).snapshot
      );
    });
  });

  document.querySelectorAll('[data-appt-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [id, status] = btn.getAttribute('data-appt-status').split(':');
      runShopAction(async () =>
        (await apiRequest(`/api/shop/appointments/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status }),
        })).snapshot
      );
    });
  });

  document.getElementById('waitlist-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    runShopAction(async () =>
      (await apiRequest('/api/shop/waitlist', {
        method: 'POST',
        body: JSON.stringify({
          clientName: fd.get('clientName'),
          clientPhone: fd.get('clientPhone'),
          serviceId: fd.get('serviceId'),
        }),
      })).snapshot
    );
  });

  document.querySelectorAll('[data-call-waitlist]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [chairId, waitlistId] = btn.getAttribute('data-call-waitlist').split(':');
      const entry = state.snapshot?.waitlist.find((w) => w.id === waitlistId);
      runShopAction(async () =>
        (await apiRequest(`/api/shop/chairs/${chairId}/start`, {
          method: 'POST',
          body: JSON.stringify({
            waitlistId,
            clientName: entry?.client_name,
            serviceId: entry?.service_id,
          }),
        })).snapshot
      );
    });
  });

  document.querySelectorAll('[data-cancel-waitlist]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-cancel-waitlist');
      runShopAction(async () =>
        (await apiRequest(`/api/shop/waitlist/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'cancelled' }),
        })).snapshot
      );
    });
  });

  document.getElementById('service-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const priceCents = Math.round(Number(String(fd.get('priceReais')).replace(',', '.')) * 100) || 0;
    runShopAction(() =>
      apiRequest('/api/shop/services', {
        method: 'POST',
        body: JSON.stringify({
          name: fd.get('name'),
          durationMinutes: Number(fd.get('durationMinutes')),
          priceCents,
        }),
      })
    );
  });

  document.querySelectorAll('[data-edit-service]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-edit-service');
      const svc = state.ownerSummary?.services.find((s) => s.id === id);
      if (svc) {
        state.modal = { type: 'service', service: svc };
        render();
      }
    });
  });

  document.querySelectorAll('[data-delete-service]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-delete-service');
      runShopAction(() => apiRequest(`/api/shop/services/${id}`, { method: 'DELETE' }));
    });
  });

  document.getElementById('settings-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    runShopAction(async () => {
      const res = await apiRequest('/api/shop/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          name: fd.get('name'),
          phone: fd.get('phone'),
          address: fd.get('address'),
          open_time: fd.get('open_time'),
          close_time: fd.get('close_time'),
        }),
      });
      state.savedMsg = 'Configurações salvas com sucesso!';
      setTimeout(() => {
        state.savedMsg = null;
        render();
      }, 3000);
      return res;
    });
  });

  document.getElementById('close-modal')?.addEventListener('click', () => {
    state.modal = null;
    render();
  });
  document.getElementById('cancel-modal')?.addEventListener('click', () => {
    state.modal = null;
    render();
  });
  document.getElementById('modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') {
      state.modal = null;
      render();
    }
  });

  document.querySelectorAll('[data-start-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.modal && state.modal.type === 'start') {
        state.modal.source = btn.getAttribute('data-start-source');
        render();
      }
    });
  });

  document.getElementById('start-session-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const chairId = fd.get('chairId');
    const source = fd.get('source');
    let payload = {};
    if (source === 'appointment') {
      payload = { appointmentId: fd.get('appointmentId') };
    } else if (source === 'waitlist') {
      const waitlistId = fd.get('waitlistId');
      const entry = state.snapshot?.waitlist.find((w) => w.id === waitlistId);
      payload = { waitlistId, clientName: entry?.client_name, serviceId: entry?.service_id };
    } else {
      payload = { clientName: fd.get('clientName'), serviceId: fd.get('serviceId') };
    }
    state.modal = null;
    await runShopAction(async () =>
      (await apiRequest(`/api/shop/chairs/${chairId}/start`, {
        method: 'POST',
        body: JSON.stringify(payload),
      })).snapshot
    );
  });

  document.getElementById('chair-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const chairId = fd.get('chairId');
    const payload = {
      label: fd.get('label'),
      barberName: fd.get('barberName'),
      barberSpecialty: fd.get('barberSpecialty'),
      number: Number(fd.get('number')) || undefined,
    };
    state.modal = null;
    await runShopAction(async () => {
      if (chairId) {
        return (await apiRequest(`/api/shop/chairs/${chairId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        })).snapshot;
      }
      return (await apiRequest('/api/shop/chairs', {
        method: 'POST',
        body: JSON.stringify(payload),
      })).snapshot;
    });
  });

  document.getElementById('edit-service-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const serviceId = fd.get('serviceId');
    const priceCents = Math.round(Number(String(fd.get('priceReais')).replace(',', '.')) * 100) || 0;
    state.modal = null;
    await runShopAction(() =>
      apiRequest(`/api/shop/services/${serviceId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: fd.get('name'),
          durationMinutes: Number(fd.get('durationMinutes')),
          priceCents,
        }),
      })
    );
  });

  document.getElementById('appointment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      clientName: fd.get('clientName'),
      clientPhone: fd.get('clientPhone'),
      serviceId: fd.get('serviceId') || null,
      chairId: fd.get('chairId') || null,
      scheduledAt: new Date(fd.get('scheduledAt')).toISOString(),
      notes: fd.get('notes'),
    };
    state.modal = null;
    await runShopAction(async () =>
      (await apiRequest('/api/shop/appointments', {
        method: 'POST',
        body: JSON.stringify(payload),
      })).snapshot
    );
  });
}

init();
