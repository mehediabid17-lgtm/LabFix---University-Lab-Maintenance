import {
  ALLOWED_SIGNIN_DOMAIN,
  COMPLAINT_PRIORITIES,
  PROBLEM_CATEGORIES,
  ROLE_LABELS,
  TECHNICIAN_ROSTER,
  computeComputerStatusAfterComplaintChange,
  computeLabAnalytics,
  deriveIdFromEmail,
  deriveNameFromEmail,
  filterComplaints,
  formatRelativeTime,
  getPcNumbersList,
  isAllowedDiuEmail,
  isValidRole,
  normalizeLabCode,
  resolveComputerByQrInput,
  validateComplaintSubmission,
  validateComputerForm,
  validateLabForm,
  validateLoginForm,
} from '/shared/labfix-logic.js';
import {
  authFetch,
  getActiveSession,
  logOut,
  signInWithDiuAccount,
} from './auth.js';
import { renderQrSvg } from './qr.js';

const ROLE_DEFAULT_VIEW = {
  student: 'student:report',
  admin: 'admin:overview',
  technician: 'technician:workbench',
};

const ROLE_ALLOWED_VIEWS = {
  student: ['student:report', 'student:my-complaints'],
  admin: ['admin:overview', 'admin:queue', 'admin:assets'],
  technician: ['technician:workbench', 'technician:lookup'],
};

function getDefaultViewForRole(role) {
  return ROLE_DEFAULT_VIEW[role] || 'student:report';
}

function isViewAllowedForRole(role, view) {
  return (ROLE_ALLOWED_VIEWS[role] || []).includes(view);
}

const state = {
  authUser: null,
  authReady: false,
  loadingCloud: false,
  bannerError: null,
  profile: null,
  labs: [],
  computers: [],
  complaints: [],
  notifications: [],

  // Login Screen state
  loginRole: 'student',
  loginPasswordVisible: false,
  loginSubmitting: false,

  activeRole: 'student',
  activeView: 'student:report',
  notificationsOpen: false,

  // Student state
  studentLabId: null,
  studentLabInput: '',
  studentPcNumber: '',
  studentComputerId: '',
  qrMessage: null,
  createdTicket: null,
  studentStatusFilter: 'all',
  studentLabFilter: '',
  studentSearch: '',

  // Admin state
  adminOverviewLabFilter: '',
  adminSearch: '',
  adminStatusFilter: 'all',
  adminLabFilter: '',
  adminPriorityFilter: 'all',
  adminCategoryFilter: 'all',
  assetLabFilter: '',
  showAddLab: false,
  showAddComputer: false,

  // Technician state
  techFilter: 'all',
  wbStatusFilter: 'all',
  wbLabFilter: '',
  wbSearch: '',
  techLookupLabFilter: '',
  selectedWbComplaintId: null,

  // Modals
  profileModalOpen: false,
  modalComplaintId: null,
  modalQrComputerId: null,
};

const $ = (id) => document.getElementById(id);

function cloneTemplate(templateId) {
  const tpl = $(templateId);
  return tpl.content.firstElementChild.cloneNode(true);
}

function createOption(value, label) {
  const opt = cloneTemplate('tpl-select-option');
  opt.value = String(value);
  opt.textContent = label;
  return opt;
}

function populateSelect(selectEl, options, selectedValue) {
  selectEl.replaceChildren(...options.map((o) => createOption(o.value, o.label)));
  if (selectedValue !== undefined && selectedValue !== null) {
    selectEl.value = String(selectedValue);
  }
}

function renderStatusBadge(container, status) {
  const tplId =
    status === 'resolved'
      ? 'tpl-status-resolved'
      : status === 'in_progress'
        ? 'tpl-status-in-progress'
        : 'tpl-status-pending';
  container.replaceChildren(cloneTemplate(tplId));
}

function renderPriorityBadge(container, priority) {
  const tplId =
    priority === 'critical'
      ? 'tpl-priority-critical'
      : priority === 'high'
        ? 'tpl-priority-high'
        : priority === 'medium'
          ? 'tpl-priority-medium'
          : 'tpl-priority-low';
  container.replaceChildren(cloneTemplate(tplId));
}

function renderPcStatusBadge(container, status) {
  const tplId =
    status === 'operational'
      ? 'tpl-pc-status-operational'
      : status === 'under_maintenance'
        ? 'tpl-pc-status-maintenance'
        : 'tpl-pc-status-issue';
  container.replaceChildren(cloneTemplate(tplId));
}

function getComputersById() {
  return new Map(state.computers.map((pc) => [pc.id, pc]));
}

function getLabsById() {
  return new Map(state.labs.map((lab) => [lab.id, lab]));
}

function matchesPcNumber(pcCode, pcNum) {
  if (!pcCode || !pcNum) return false;
  return new RegExp(`(?:^|[\\s-])PC${pcNum}$`, 'i').test(pcCode.trim());
}

function extractPcNumberFromCode(pcCode) {
  const match = typeof pcCode === 'string' ? pcCode.trim().match(/PC(\d{2})$/i) : null;
  return match ? match[1] : '';
}

function setBannerError(msg) {
  state.bannerError = msg;
  renderShell();
}

function selectView(view) {
  if (!state.authUser) return;
  if (!isViewAllowedForRole(state.activeRole, view)) {
    state.activeView = getDefaultViewForRole(state.activeRole);
  } else {
    state.activeView = view;
  }
  renderAll();
}

function setLoginRole(role) {
  if (!isValidRole(role)) return;
  state.loginRole = role;
  document.querySelectorAll('#login-role-selector .login-role-btn').forEach((btn) => {
    const selected = btn.dataset.role === role;
    btn.classList.toggle('is-active', selected);
    btn.setAttribute('aria-pressed', String(selected));
  });
  $('err-login-role').hidden = true;
  $('err-login-role').textContent = '';
  $('login-submit-error').hidden = true;
  if (!state.loginSubmitting) {
    $('login-submit-btn').textContent = `Sign in as ${ROLE_LABELS[role] || 'Student'}`;
  }
}

function clearLoginFormErrors() {
  for (const id of ['err-login-role', 'err-login-email', 'err-login-password', 'login-submit-error']) {
    $(id).hidden = true;
    $(id).textContent = '';
  }
}

function validateLoginEmailFieldOnly() {
  const email = $('login-email').value.trim();
  const errEl = $('err-login-email');
  if (!email) {
    errEl.hidden = true;
    errEl.textContent = '';
    return;
  }
  if (!isAllowedDiuEmail(email)) {
    errEl.hidden = false;
    errEl.textContent = `Use a valid university email ending with @${ALLOWED_SIGNIN_DOMAIN}.`;
  } else {
    errEl.hidden = true;
    errEl.textContent = '';
  }
}

function applyRoleBadge(el, role) {
  el.textContent = ROLE_LABELS[role] || 'Student';
  el.classList.toggle('is-student', role === 'student');
  el.classList.toggle('is-admin', role === 'admin');
  el.classList.toggle('is-technician', role === 'technician');
}

function resetWorkspaceState() {
  state.authUser = null;
  state.profile = null;
  state.labs = [];
  state.computers = [];
  state.complaints = [];
  state.notifications = [];
  state.loadingCloud = false;
  state.bannerError = null;
  state.notificationsOpen = false;
  state.studentLabId = null;
  state.studentLabInput = '';
  state.studentPcNumber = '';
  state.studentComputerId = '';
  state.qrMessage = null;
  state.createdTicket = null;
  state.studentStatusFilter = 'all';
  state.studentLabFilter = '';
  state.studentSearch = '';
  state.adminOverviewLabFilter = '';
  state.adminSearch = '';
  state.adminStatusFilter = 'all';
  state.adminLabFilter = '';
  state.adminPriorityFilter = 'all';
  state.adminCategoryFilter = 'all';
  state.assetLabFilter = '';
  state.showAddLab = false;
  state.showAddComputer = false;
  state.techFilter = 'all';
  state.wbStatusFilter = 'all';
  state.wbLabFilter = '';
  state.wbSearch = '';
  state.techLookupLabFilter = '';
  state.selectedWbComplaintId = null;
  state.profileModalOpen = false;
  state.modalComplaintId = null;
  state.modalQrComputerId = null;
  state.activeRole = 'student';
  state.activeView = 'student:report';
}

function handleLogout(reasonMessage = null) {
  logOut();
  closeProfileModal();
  closeComplaintModal();
  closeQrModal();
  resetWorkspaceState();
  $('report-name').value = '';
  $('report-student-id').value = '';
  $('login-password').value = '';
  state.loginPasswordVisible = false;
  $('login-password').type = 'password';
  $('login-toggle-pw').textContent = 'Show';
  $('login-toggle-pw').setAttribute('aria-label', 'Show password');
  clearLoginFormErrors();
  setLoginRole('student');
  if (reasonMessage) {
    $('login-submit-error').hidden = false;
    $('login-submit-error').textContent = reasonMessage;
  }
  renderAll();
  $('login-email').focus();
}

async function loadCloudWorkspace() {
  if (!state.authUser) return;
  state.loadingCloud = true;
  state.bannerError = null;
  renderShell();
  try {
    const res = await authFetch('/api/workspace');
    if (res.status === 401) {
      handleLogout('Your session has expired. Please sign in again.');
      return;
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || 'Unable to load MySQL workspace.');
    }
    const data = await res.json();
    state.profile = data.user;
    state.authUser = data.user;
    state.activeRole = isValidRole(data.user?.role) ? data.user.role : state.activeRole;
    if (!isViewAllowedForRole(state.activeRole, state.activeView)) {
      state.activeView = getDefaultViewForRole(state.activeRole);
    }
    state.labs = data.labs;
    state.computers = data.computers;
    state.complaints = data.complaints;
    state.notifications = data.notifications;

    if (!state.studentLabId || !data.labs.some((l) => l.id === state.studentLabId)) {
      state.studentLabId = data.labs[0]?.id ?? null;
    }
    if (
      state.studentComputerId &&
      !data.computers.some((pc) => pc.id === Number(state.studentComputerId))
    ) {
      state.studentComputerId = '';
    }
    if (
      !state.selectedWbComplaintId ||
      !data.complaints.some((c) => c.id === state.selectedWbComplaintId)
    ) {
      state.selectedWbComplaintId = data.complaints[0]?.id ?? null;
    }

    syncStudentProfileInputs();
  } catch (err) {
    state.bannerError = err instanceof Error ? err.message : 'Could not reach MySQL backend.';
  } finally {
    state.loadingCloud = false;
    renderAll();
  }
}

async function readApiError(res, fallback) {
  if (res.status === 401) {
    handleLogout('Your session has expired. Please sign in again.');
    return new Error('Session expired. Please sign in again.');
  }
  const body = await res.json().catch(() => ({}));
  return new Error(body.error || fallback);
}

async function saveProfile(updates) {
  if (!state.authUser) {
    throw new Error('User must be signed in.');
  }
  const res = await authFetch('/api/auth/profile', {
    method: 'PUT',
    body: JSON.stringify({
      fullName: updates.fullName,
      studentOrStaffId: updates.studentOrStaffId,
      department: updates.department,
    }),
  });
  if (!res.ok) {
    throw await readApiError(res, 'Failed to save profile.');
  }
  const data = await res.json();
  state.profile = data.user;
  state.authUser = data.user;
  syncStudentProfileInputs();
  renderAll();
}

async function submitComplaint(input) {
  if (!state.authUser || state.activeRole !== 'student') {
    throw new Error('Only signed-in students can submit complaints.');
  }
  const res = await authFetch('/api/complaints', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw await readApiError(res, 'Failed to submit complaint.');
  }
  const data = await res.json();
  await loadCloudWorkspace();
  return data.complaint;
}

async function updateComplaint(complaintId, updates) {
  if (!state.authUser) {
    throw new Error('User must be signed in.');
  }
  const res = await authFetch(`/api/complaints/${complaintId}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
  if (!res.ok) {
    throw await readApiError(res, 'Failed to update complaint.');
  }
  const data = await res.json();
  state.labs = data.labs;
  state.computers = data.computers;
  state.complaints = data.complaints;
  state.notifications = data.notifications;
  renderAll();
}

async function createLab(input) {
  if (!state.authUser || state.activeRole !== 'admin') {
    throw new Error('Only administrators can create laboratories.');
  }
  const res = await authFetch('/api/labs', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw await readApiError(res, 'Failed to create laboratory.');
  }
  await loadCloudWorkspace();
}

async function createComputer(input) {
  if (!state.authUser || state.activeRole !== 'admin') {
    throw new Error('Only administrators can register workstations.');
  }
  const res = await authFetch('/api/computers', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw await readApiError(res, 'Failed to register workstation.');
  }
  await loadCloudWorkspace();
}

async function markAllNotificationsRead() {
  if (!state.authUser) return;
  state.notifications = state.notifications.map((n) => ({ ...n, isRead: true }));
  renderNotifications();
  await authFetch('/api/notifications/read', {
    method: 'POST',
    body: JSON.stringify({}),
  }).catch(() => undefined);
}

async function selectNotification(item) {
  if (!state.authUser) return;
  state.notifications = state.notifications.map((n) =>
    n.id === item.id ? { ...n, isRead: true } : n,
  );
  state.notificationsOpen = false;
  renderNotifications();

  await authFetch('/api/notifications/read', {
    method: 'POST',
    body: JSON.stringify({ notificationId: item.id }),
  }).catch(() => undefined);

  const target = state.complaints.find(
    (c) => c.id === item.complaintId || c.ticketNumber === item.ticketNumber,
  );
  if (target) {
    openComplaintModal(target.id);
  }
}

/* ==================== RENDERING ==================== */

function renderShell() {
  const isAuthenticated = Boolean(state.authUser);
  $('login-screen').hidden = isAuthenticated;
  $('app-shell').hidden = !isAuthenticated;
  if (!isAuthenticated) return;

  const activeRole = isValidRole(state.profile?.role)
    ? state.profile.role
    : isValidRole(state.authUser?.role)
      ? state.authUser.role
      : 'student';
  state.activeRole = activeRole;

  if (!isViewAllowedForRole(activeRole, state.activeView)) {
    state.activeView = getDefaultViewForRole(activeRole);
  }

  const navItems =
    activeRole === 'student'
      ? [
          { view: 'student:report', label: 'Report Issue', iconTpl: 'tpl-icon-plus-circle' },
          { view: 'student:my-complaints', label: 'My Complaints', iconTpl: 'tpl-icon-clipboard' },
        ]
      : activeRole === 'admin'
        ? [
            { view: 'admin:overview', label: 'Overview & Reports', iconTpl: 'tpl-icon-dashboard' },
            { view: 'admin:queue', label: 'Complaint Queue', iconTpl: 'tpl-icon-clipboard' },
            { view: 'admin:assets', label: 'Labs & PCs', iconTpl: 'tpl-icon-server' },
          ]
        : [
            { view: 'technician:workbench', label: 'Maintenance Queue', iconTpl: 'tpl-icon-wrench' },
            { view: 'technician:lookup', label: 'Workstation Lookup', iconTpl: 'tpl-icon-qr' },
          ];

  const navNodes = navItems.map((item) => {
    const btn = cloneTemplate('tpl-nav-item');
    const active = item.view === state.activeView;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    btn.querySelector('.nav-icon-slot').replaceChildren(cloneTemplate(item.iconTpl));
    btn.querySelector('.nav-label').textContent = item.label;
    btn.addEventListener('click', () => {
      selectView(item.view);
    });
    return btn;
  });
  $('header-nav').replaceChildren(...navNodes);

  const userEmail = state.profile?.email || state.authUser?.email || '';
  const userName =
    state.profile?.fullName?.trim() ||
    state.authUser?.fullName?.trim() ||
    deriveNameFromEmail(userEmail);
  $('topbar-user-name').textContent = userName;
  $('topbar-user-email').textContent = userEmail;
  applyRoleBadge($('topbar-role-badge'), activeRole);

  const activeNavLabel =
    navItems.find((item) => item.view === state.activeView)?.label ?? 'Workspace';
  $('current-page-title').textContent = activeNavLabel;

  $('banner-error').hidden = !state.bannerError;
  $('banner-error-text').textContent = state.bannerError ?? '';

  $('loading-cloud').hidden = !state.loadingCloud;

  const views = [
    ['view-student-report', 'student:report'],
    ['view-student-my-complaints', 'student:my-complaints'],
    ['view-admin-overview', 'admin:overview'],
    ['view-admin-queue', 'admin:queue'],
    ['view-admin-assets', 'admin:assets'],
    ['view-technician-workbench', 'technician:workbench'],
    ['view-technician-lookup', 'technician:lookup'],
  ];

  for (const [elId, viewKey] of views) {
    const allowed = isViewAllowedForRole(activeRole, viewKey);
    $(elId).hidden = state.loadingCloud || !allowed || state.activeView !== viewKey;
  }

  renderNotifications();
}

function renderNotifications() {
  const unreadCount = state.notifications.filter((n) => !n.isRead).length;
  const badge = $('notifications-badge');
  badge.hidden = unreadCount === 0;
  badge.textContent = String(unreadCount);
  $('notifications-toggle-btn').setAttribute('aria-label', `Notifications (${unreadCount} unread)`);
  $('notifications-toggle-btn').setAttribute('aria-expanded', String(state.notificationsOpen));

  $('notifications-popover').hidden = !state.notificationsOpen;
  $('notif-header-count').textContent = `Notifications (${unreadCount} unread)`;
  $('mark-all-read-btn').hidden = unreadCount === 0;

  const list = $('notifications-list');
  const empty = $('notifications-empty');
  if (state.notifications.length === 0) {
    list.replaceChildren();
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  const nodes = state.notifications.map((item) => {
    const btn = cloneTemplate('tpl-notification-item');
    btn.classList.toggle('is-read', Boolean(item.isRead));
    btn.querySelector('.notif-item-title').textContent = item.title;
    btn.querySelector('.notif-item-meta').textContent =
      `${item.ticketNumber} · ${formatRelativeTime(item.createdAt)}`;
    btn.querySelector('.notif-item-msg').textContent = item.message;
    btn.addEventListener('click', () => void selectNotification(item));
    return btn;
  });
  list.replaceChildren(...nodes);
}

function syncStudentProfileInputs() {
  const email = state.profile?.email || state.authUser?.email || '';
  const derivedName = state.profile?.fullName?.trim() || deriveNameFromEmail(email);
  const derivedId = state.profile?.studentOrStaffId?.trim() || deriveIdFromEmail(email);
  $('report-name').value = derivedName;
  $('report-student-id').value = derivedId;
  if (derivedName) $('err-report-name').hidden = true;
  if (derivedId) $('err-report-student-id').hidden = true;
}

function renderStudentPortal() {
  const computersById = getComputersById();
  const labsById = getLabsById();

  if (!labsById.has(state.studentLabId) && state.labs[0]) {
    state.studentLabId = state.labs[0].id;
  }

  $('student-goto-complaints-btn').textContent = `Track My Complaints (${state.complaints.length})`;

  const banner = $('student-created-banner');
  if (state.createdTicket) {
    banner.hidden = false;
    $('student-created-title').textContent =
      `Complaint ${state.createdTicket.ticketNumber} submitted successfully`;
    $('student-created-desc').textContent =
      `${computersById.get(state.createdTicket.computerId)?.pcCode ?? 'Workstation'} has been flagged for department triage and technician assignment.`;
  } else {
    banner.hidden = true;
  }

  const qrMsgEl = $('qr-lookup-message');
  if (state.qrMessage) {
    qrMsgEl.hidden = false;
    qrMsgEl.textContent = state.qrMessage.text;
    qrMsgEl.classList.toggle('is-success', state.qrMessage.type === 'success');
    qrMsgEl.classList.toggle('is-error', state.qrMessage.type === 'error');
  } else {
    qrMsgEl.hidden = true;
  }

  const selectedLab = labsById.get(state.studentLabId);
  $('student-selected-lab-info').textContent = selectedLab
    ? `${selectedLab.name} · ${selectedLab.building}`
    : 'Choose a room below';

  const computersInLab = state.computers.filter((pc) => pc.labId === state.studentLabId);
  const selectedPc = state.studentComputerId
    ? computersById.get(Number(state.studentComputerId))
    : undefined;

  const qrBtn = $('student-open-selected-qr-btn');
  if (selectedPc) {
    qrBtn.hidden = false;
    $('student-open-selected-qr-label').textContent = `View ${selectedPc.pcCode} QR & History`;
  } else {
    qrBtn.hidden = true;
  }

  const targetLabText = normalizeLabCode(state.studentLabInput);
  if (targetLabText && state.studentPcNumber) {
    $('student-target-pc-label').textContent = `${targetLabText} - PC${state.studentPcNumber}`;
  } else if (targetLabText) {
    $('student-target-pc-label').textContent = `${targetLabText} (Select PC 01–25)`;
  } else if (state.studentPcNumber) {
    $('student-target-pc-label').textContent = `Enter lab · PC${state.studentPcNumber}`;
  } else {
    $('student-target-pc-label').textContent = selectedPc?.pcCode ?? 'Enter lab & select PC';
  }

  // Lab tabs
  const tabNodes = state.labs.map((lab) => {
    const btn = cloneTemplate('tpl-lab-tab');
    const selected = lab.id === state.studentLabId;
    btn.classList.toggle('is-active', selected);
    btn.setAttribute('aria-selected', String(selected));
    btn.querySelector('span').textContent = lab.code;
    btn.addEventListener('click', () => handleStudentSelectLab(lab.id));
    return btn;
  });
  $('student-lab-tablist').replaceChildren(...tabNodes);

  // PC grid
  const pcGrid = $('student-pc-grid');
  const pcEmpty = $('student-pc-empty');
  if (computersInLab.length === 0) {
    pcGrid.replaceChildren();
    pcEmpty.hidden = false;
  } else {
    pcEmpty.hidden = true;
    const pcCards = computersInLab.map((pc) => {
      const card = cloneTemplate('tpl-pc-card');
      const selected = Number(state.studentComputerId) === pc.id;
      card.classList.toggle('is-selected', selected);
      card.setAttribute('aria-pressed', String(selected));
      const monitorIcon = card.querySelector('.pc-icon-monitor');
      const wrenchIcon = card.querySelector('.pc-icon-wrench');
      const underMaint = pc.status === 'under_maintenance';
      monitorIcon.hidden = underMaint;
      wrenchIcon.hidden = !underMaint;
      card.querySelector('.pc-card-code-text').textContent = pc.pcCode;
      renderPcStatusBadge(card.querySelector('.pc-status-slot'), pc.status);
      card.querySelector('.pc-card-seat').textContent = pc.seatLabel;
      card.querySelector('.pc-card-specs').textContent = `${pc.cpu} · ${pc.os}`;
      card.addEventListener('click', () => {
        state.studentLabId = pc.labId;
        state.studentComputerId = pc.id;
        state.studentLabInput = labsById.get(pc.labId)?.code ?? state.studentLabInput;
        const pcNum = extractPcNumberFromCode(pc.pcCode);
        if (pcNum) state.studentPcNumber = pcNum;
        $('err-report-lab').hidden = true;
        $('err-report-pc').hidden = true;
        renderStudentPortal();
      });
      return card;
    });
    pcGrid.replaceChildren(...pcCards);
  }

  // Form inputs
  if ($('report-lab-input') && document.activeElement !== $('report-lab-input')) {
    $('report-lab-input').value = state.studentLabInput;
  }
  populateSelect(
    $('report-pc-select'),
    [
      { value: '', label: 'Select PC Number...' },
      ...getPcNumbersList().map((n) => ({ value: n, label: `PC${n}` })),
    ],
    state.studentPcNumber,
  );

  // My complaints view
  document.querySelectorAll('#student-status-filters .seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.status === state.studentStatusFilter);
  });
  if ($('student-lab-filter') && document.activeElement !== $('student-lab-filter')) {
    $('student-lab-filter').value = state.studentLabFilter;
  }

  const filtered = filterComplaints(
    state.complaints,
    {
      search: state.studentSearch,
      labId: 'all',
      labQuery: state.studentLabFilter,
      status: state.studentStatusFilter,
      priority: 'all',
      category: 'all',
      assignedTechnician: 'all',
    },
    computersById,
    labsById,
  );

  const listEl = $('student-complaints-list');
  const emptyEl = $('student-complaints-empty');
  if (filtered.length === 0) {
    listEl.replaceChildren();
    listEl.hidden = true;
    emptyEl.hidden = false;
  } else {
    emptyEl.hidden = true;
    listEl.hidden = false;
    const rows = filtered.map((c) => {
      const pc = computersById.get(c.computerId);
      const lab = labsById.get(c.labId);
      const row = cloneTemplate('tpl-student-complaint-row');
      row.querySelector('.row-ticket').textContent = c.ticketNumber;
      row.querySelector('.row-pc').textContent = pc?.pcCode ?? `PC-${c.computerId}`;
      row.querySelector('.row-lab').textContent = lab?.code ?? 'LAB';
      row.querySelector('.row-category').textContent = c.category;
      row.querySelector('.row-time').textContent = formatRelativeTime(c.createdAt);
      row.querySelector('.row-title').textContent = c.title;
      renderStatusBadge(row.querySelector('.row-status-slot'), c.status);
      renderPriorityBadge(row.querySelector('.row-priority-slot'), c.priority);
      row.querySelector('.row-tech').textContent = c.assignedTechnician ?? 'Awaiting assignment';
      const btn = row.querySelector('.row-inspect-btn');
      btn.textContent = `View Timeline (${c.logs.length})`;
      btn.addEventListener('click', () => openComplaintModal(c.id));
      return row;
    });
    listEl.replaceChildren(...rows);
  }
}

function handleStudentSelectLab(labId) {
  state.studentLabId = labId;
  const lab = getLabsById().get(labId);
  if (lab) {
    state.studentLabInput = lab.code;
  }
  const firstPc = state.computers.find((pc) => pc.labId === labId);
  state.studentComputerId = firstPc ? firstPc.id : '';
  state.studentPcNumber = firstPc ? extractPcNumberFromCode(firstPc.pcCode) : '';
  state.qrMessage = null;
  $('err-report-lab').hidden = true;
  $('err-report-pc').hidden = true;
  renderStudentPortal();
}

function handleQrLookup(rawCode) {
  const inputEl = $('qr-lookup-input');
  const query = rawCode ?? inputEl.value;
  const labsById = getLabsById();
  const match = resolveComputerByQrInput(state.computers, query);
  if (!match) {
    state.qrMessage = {
      type: 'error',
      text: `No workstation found for "${query.trim() || 'empty input'}". Try AB1-101-PC04.`,
    };
    renderStudentPortal();
    return;
  }
  state.studentLabId = match.labId;
  state.studentComputerId = match.id;
  state.studentLabInput = labsById.get(match.labId)?.code ?? '';
  state.studentPcNumber = extractPcNumberFromCode(match.pcCode);
  inputEl.value = match.pcCode;
  $('err-report-lab').hidden = true;
  $('err-report-pc').hidden = true;
  state.qrMessage = {
    type: 'success',
    text: `QR matched ${match.pcCode} in ${labsById.get(match.labId)?.code ?? 'Lab'} (${match.seatLabel}).`,
  };
  renderStudentPortal();
}

function renderAdminDashboard() {
  const computersById = getComputersById();
  const labsById = getLabsById();
  const analytics = computeLabAnalytics(state.labs, state.computers, state.complaints);

  // Overview KPIs
  $('kpi-total').textContent = String(analytics.totalComplaints);
  $('kpi-pcs-meta').textContent =
    `${analytics.operationalPcs} of ${analytics.totalPcs} PCs operational`;
  $('kpi-pending').textContent = String(analytics.pendingCount);
  $('kpi-in-progress').textContent = String(analytics.inProgressCount);
  $('kpi-resolved').textContent = String(analytics.resolvedCount);
  $('kpi-resolution-meta').textContent =
    `${analytics.resolutionRate}% resolved · ${analytics.avgResolutionHours}h avg`;

  if (
    $('admin-overview-lab-filter') &&
    document.activeElement !== $('admin-overview-lab-filter')
  ) {
    $('admin-overview-lab-filter').value = state.adminOverviewLabFilter;
  }
  const overviewLabQuery = state.adminOverviewLabFilter.trim().toLowerCase();
  const overviewLabs = overviewLabQuery
    ? analytics.byLab.filter(
        (r) =>
          r.labCode.toLowerCase().includes(overviewLabQuery) ||
          r.labName.toLowerCase().includes(overviewLabQuery),
      )
    : analytics.byLab;
  const maxTotal = Math.max(1, ...overviewLabs.map((r) => r.total));
  const labBarNodes = overviewLabs.map((row) => {
    const el = cloneTemplate('tpl-admin-lab-bar');
    el.querySelector('.lab-bar-code').textContent = row.labCode;
    el.querySelector('.lab-bar-title').textContent = row.labName;
    el.querySelector('.lab-bar-counts').textContent = `${row.open} open · ${row.resolved} fixed`;
    const openPct = Math.round((row.open / maxTotal) * 100);
    const resolvedPct = Math.round((row.resolved / maxTotal) * 100);
    const openRect = el.querySelector('.lab-bar-open');
    const resolvedRect = el.querySelector('.lab-bar-resolved');
    openRect.setAttribute('width', String(openPct));
    resolvedRect.setAttribute('x', String(openPct));
    resolvedRect.setAttribute('width', String(resolvedPct));
    return el;
  });
  $('admin-by-lab-list').replaceChildren(...labBarNodes);

  const catNodes = analytics.byCategory.map((item) => {
    const el = cloneTemplate('tpl-admin-category-row');
    el.querySelector('.cat-name').textContent = item.category;
    el.querySelector('.cat-count').textContent = String(item.count);
    return el;
  });
  $('admin-by-category-list').replaceChildren(...catNodes);

  const recNodes = analytics.recurringPcs.map((row) => {
    const el = cloneTemplate('tpl-admin-recurring-row');
    el.querySelector('.rec-pc').textContent = row.pcCode;
    el.querySelector('.rec-meta').textContent =
      ` ${row.labCode} · ${row.openIssues} open / ${row.totalIssues} total`;
    const btn = el.querySelector('.rec-inspect-btn');
    const pc = computersById.get(row.computerId);
    if (pc) {
      btn.addEventListener('click', () => openQrModal(pc.id));
    } else {
      btn.hidden = true;
    }
    return el;
  });
  $('admin-recurring-list').replaceChildren(...recNodes);

  // Queue filters & table
  document.querySelectorAll('#admin-status-filters .seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.status === state.adminStatusFilter);
  });
  if ($('filter-lab') && document.activeElement !== $('filter-lab')) {
    $('filter-lab').value = state.adminLabFilter;
  }

  const filteredQueue = filterComplaints(
    state.complaints,
    {
      search: state.adminSearch,
      labId: 'all',
      labQuery: state.adminLabFilter,
      status: state.adminStatusFilter,
      priority: state.adminPriorityFilter,
      category: state.adminCategoryFilter,
      assignedTechnician: 'all',
    },
    computersById,
    labsById,
  );

  $('admin-queue-count').textContent =
    `Showing ${filteredQueue.length} of ${state.complaints.length} tickets`;

  if (filteredQueue.length === 0) {
    $('admin-queue-empty').hidden = false;
    $('admin-queue-table-wrap').hidden = true;
    $('admin-queue-tbody').replaceChildren();
  } else {
    $('admin-queue-empty').hidden = true;
    $('admin-queue-table-wrap').hidden = false;
    const rows = filteredQueue.map((c) => {
      const pc = computersById.get(c.computerId);
      const lab = labsById.get(c.labId);
      const tr = cloneTemplate('tpl-admin-queue-row');
      tr.querySelector('.q-ticket').textContent = c.ticketNumber;
      tr.querySelector('.q-pc-lab').textContent =
        `${pc?.pcCode ?? `PC-${c.computerId}`} · ${lab?.code ?? 'LAB'}`;
      tr.querySelector('.q-title').textContent = c.title;
      tr.querySelector('.q-meta').textContent =
        `${c.category} · ${c.reporterName} · ${formatRelativeTime(c.createdAt)}`;

      const pSel = tr.querySelector('.q-priority-select');
      pSel.setAttribute('aria-label', `Priority for ${c.ticketNumber}`);
      pSel.value = c.priority;
      pSel.addEventListener('change', (e) => {
        void updateComplaint(c.id, { priority: e.target.value }).catch((err) => {
          setBannerError(err instanceof Error ? err.message : 'Failed to update priority.');
          renderAdminDashboard();
        });
      });

      const tSel = tr.querySelector('.q-tech-select');
      tSel.setAttribute('aria-label', `Assign technician for ${c.ticketNumber}`);
      populateSelect(
        tSel,
        [
          { value: '', label: 'Unassigned' },
          ...TECHNICIAN_ROSTER.map((t) => ({ value: t.name, label: t.name })),
        ],
        c.assignedTechnician ?? '',
      );
      tSel.addEventListener('change', (e) => {
        void updateComplaint(c.id, { assignedTechnician: e.target.value || null }).catch((err) => {
          setBannerError(err instanceof Error ? err.message : 'Failed to assign technician.');
          renderAdminDashboard();
        });
      });

      renderStatusBadge(tr.querySelector('.q-status-slot'), c.status);
      tr.querySelector('.q-inspect-btn').addEventListener('click', () => openComplaintModal(c.id));
      return tr;
    });
    $('admin-queue-tbody').replaceChildren(...rows);
  }

  // Assets view
  $('add-lab-form').hidden = !state.showAddLab;
  $('add-pc-form').hidden = !state.showAddComputer;
  if ($('new-pc-number')) {
    populateSelect(
      $('new-pc-number'),
      getPcNumbersList().map((n) => ({ value: n, label: `PC${n}` })),
      $('new-pc-number').value || '01',
    );
  }
  if ($('asset-lab-filter') && document.activeElement !== $('asset-lab-filter')) {
    $('asset-lab-filter').value = state.assetLabFilter;
  }

  const labCards = state.labs.map((lab) => {
    const labPcs = state.computers.filter((pc) => pc.labId === lab.id);
    const openTickets = state.complaints.filter(
      (c) => c.labId === lab.id && c.status !== 'resolved',
    ).length;
    const card = cloneTemplate('tpl-admin-lab-card');
    card.querySelector('.lc-code').textContent = lab.code;
    card.querySelector('.lc-name').textContent = lab.name;
    card.querySelector('.lc-building').textContent = lab.building;
    card.querySelector('.lc-cap').textContent = `${labPcs.length} / ${lab.capacity} PCs`;
    card.querySelector('.lc-tech').textContent = `Lead: ${lab.leadTechnicianName}`;
    card.querySelector('.lc-open').textContent =
      `${openTickets} open ${openTickets === 1 ? 'issue' : 'issues'}`;
    return card;
  });
  $('admin-labs-grid').replaceChildren(...labCards);

  const assetLabQuery = state.assetLabFilter.trim().toLowerCase();
  const filteredPcs = !assetLabQuery
    ? state.computers
    : state.computers.filter((pc) => {
        const lab = labsById.get(pc.labId);
        return (
          (lab?.code ?? '').toLowerCase().includes(assetLabQuery) ||
          (lab?.name ?? '').toLowerCase().includes(assetLabQuery) ||
          pc.pcCode.toLowerCase().includes(assetLabQuery)
        );
      });

  $('admin-pcs-count').textContent = `Registered Workstations (${filteredPcs.length})`;
  const pcRows = filteredPcs.map((pc) => {
    const lab = labsById.get(pc.labId);
    const tr = cloneTemplate('tpl-admin-pc-row');
    tr.querySelector('.pc-row-code').textContent = pc.pcCode;
    tr.querySelector('.pc-row-lab').textContent = lab?.code ?? 'LAB';
    tr.querySelector('.pc-row-seat').textContent = pc.seatLabel;
    tr.querySelector('.pc-row-specs').textContent = `${pc.cpu} · ${pc.ram} · ${pc.os}`;
    renderPcStatusBadge(tr.querySelector('.pc-row-status-slot'), pc.status);
    tr.querySelector('.pc-row-qr-btn').addEventListener('click', () => openQrModal(pc.id));
    return tr;
  });
  $('admin-pcs-tbody').replaceChildren(...pcRows);
}

function renderTechnicianWorkbench() {
  const computersById = getComputersById();
  const labsById = getLabsById();

  document.querySelectorAll('#workbench-status-filters .seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.status === state.wbStatusFilter);
  });
  if ($('workbench-lab-filter') && document.activeElement !== $('workbench-lab-filter')) {
    $('workbench-lab-filter').value = state.wbLabFilter;
  }
  if ($('tech-lookup-lab-filter') && document.activeElement !== $('tech-lookup-lab-filter')) {
    $('tech-lookup-lab-filter').value = state.techLookupLabFilter;
  }

  const queue = filterComplaints(
    state.complaints,
    {
      search: state.wbSearch,
      labId: 'all',
      labQuery: state.wbLabFilter,
      status: state.wbStatusFilter,
      priority: 'all',
      category: 'all',
      assignedTechnician: state.techFilter,
    },
    computersById,
    labsById,
  );

  if (queue.length > 0 && !queue.some((c) => c.id === state.selectedWbComplaintId)) {
    state.selectedWbComplaintId = queue[0].id;
  }

  const activeComplaint =
    queue.length === 0
      ? null
      : (queue.find((c) => c.id === state.selectedWbComplaintId) ?? queue[0]);

  $('workbench-queue-count').textContent = `Maintenance Queue (${queue.length})`;

  if (queue.length === 0) {
    $('workbench-queue-empty').hidden = false;
    $('workbench-queue-list').replaceChildren();
  } else {
    $('workbench-queue-empty').hidden = true;
    const qNodes = queue.map((item) => {
      const pc = computersById.get(item.computerId);
      const lab = labsById.get(item.labId);
      const btn = cloneTemplate('tpl-workbench-queue-item');
      const selected = activeComplaint?.id === item.id;
      btn.classList.toggle('is-selected', selected);
      if (selected) btn.setAttribute('aria-current', 'true');
      btn.querySelector('.wb-q-code').textContent =
        `${item.ticketNumber} · ${pc?.pcCode ?? `PC-${item.computerId}`}`;
      renderPriorityBadge(btn.querySelector('.wb-q-priority-slot'), item.priority);
      btn.querySelector('.wb-q-title').textContent = item.title;
      renderStatusBadge(btn.querySelector('.wb-q-status-slot'), item.status);
      btn.querySelector('.wb-q-meta').textContent =
        `${lab?.code ?? 'LAB'} · ${formatRelativeTime(item.createdAt)}`;
      btn.addEventListener('click', () => {
        state.selectedWbComplaintId = item.id;
        $('wb-action-error').hidden = true;
        renderTechnicianWorkbench();
      });
      return btn;
    });
    $('workbench-queue-list').replaceChildren(...qNodes);
  }

  if (!activeComplaint) {
    $('workbench-detail-empty').hidden = false;
    $('workbench-detail-body').hidden = true;
  } else {
    $('workbench-detail-empty').hidden = true;
    $('workbench-detail-body').hidden = false;

    $('wb-ticket-number').textContent = activeComplaint.ticketNumber;
    $('wb-category').textContent = activeComplaint.category;
    $('wb-reporter-name').textContent = activeComplaint.reporterName;
    $('wb-reporter-id').textContent = activeComplaint.reporterStudentId;
    $('wb-title').textContent = activeComplaint.title;
    renderStatusBadge($('wb-status-slot'), activeComplaint.status);
    renderPriorityBadge($('wb-priority-slot'), activeComplaint.priority);
    $('wb-description').textContent = activeComplaint.description;

    const activePc = computersById.get(activeComplaint.computerId);
    const activeLab = labsById.get(activeComplaint.labId);
    if (activePc) {
      $('wb-pc-strip').hidden = false;
      $('wb-pc-code').textContent = activePc.pcCode;
      $('wb-pc-seat').textContent = `${activeLab?.code ?? 'LAB'} · ${activePc.seatLabel}`;
      $('wb-pc-cpu').textContent = activePc.cpu;
      $('wb-pc-ram').textContent = activePc.ram;
      $('wb-pc-storage').textContent = activePc.storage;
      $('wb-pc-os').textContent = activePc.os;
    } else {
      $('wb-pc-strip').hidden = true;
    }

    const resInput = $('workbench-resolution-input');
    if (resInput.dataset.complaintId !== String(activeComplaint.id)) {
      resInput.value = activeComplaint.resolutionSummary ?? '';
      resInput.dataset.complaintId = String(activeComplaint.id);
      $('workbench-comment-input').value = '';
      $('wb-action-error').hidden = true;
    }

    $('wb-start-repair-btn').hidden = activeComplaint.status !== 'pending';
    $('wb-mark-resolved-btn').hidden = activeComplaint.status === 'resolved';
    $('wb-reopen-btn').hidden = activeComplaint.status !== 'resolved';

    $('wb-logs-heading').textContent = `Ticket Repair Log (${activeComplaint.logs.length})`;
    const logNodes = activeComplaint.logs.map((log) => {
      const el = cloneTemplate('tpl-log-item');
      el.querySelector('.log-author').textContent = log.authorName;
      el.querySelector('.log-role').textContent = log.authorRole;
      el.querySelector('.log-time').textContent = formatRelativeTime(log.createdAt);
      el.querySelector('.log-msg').textContent = log.message;
      return el;
    });
    $('wb-logs-list').replaceChildren(...logNodes);

    const prior = activePc
      ? state.complaints.filter(
          (c) => c.computerId === activePc.id && c.id !== activeComplaint.id,
        )
      : [];
    const priorWrap = $('wb-prior-wrap');
    if (prior.length === 0) {
      priorWrap.hidden = true;
    } else {
      priorWrap.hidden = false;
      $('wb-prior-heading').textContent =
        `Prior Maintenance on ${activePc.pcCode} (${prior.length})`;
      const priorNodes = prior.map((prev) => {
        const btn = cloneTemplate('tpl-prior-item');
        btn.querySelector('.prior-ticket').textContent = prev.ticketNumber;
        btn.querySelector('.prior-title').textContent = prev.title;
        renderStatusBadge(btn.querySelector('.prior-status-slot'), prev.status);
        btn.addEventListener('click', () => {
          state.selectedWbComplaintId = prev.id;
          renderTechnicianWorkbench();
        });
        return btn;
      });
      $('wb-prior-list').replaceChildren(...priorNodes);
    }
  }

  // Workstation Lookup Grid
  const lookupLabQuery = state.techLookupLabFilter.trim().toLowerCase();
  const lookupPcs = !lookupLabQuery
    ? state.computers
    : state.computers.filter((pc) => {
        const lab = labsById.get(pc.labId);
        return (
          (lab?.code ?? '').toLowerCase().includes(lookupLabQuery) ||
          (lab?.name ?? '').toLowerCase().includes(lookupLabQuery) ||
          pc.pcCode.toLowerCase().includes(lookupLabQuery)
        );
      });

  const lookupCards = lookupPcs.map((pc) => {
    const lab = labsById.get(pc.labId);
    const openCount = state.complaints.filter(
      (c) => c.computerId === pc.id && c.status !== 'resolved',
    ).length;
    const card = cloneTemplate('tpl-lookup-card');
    card.querySelector('.lk-code').textContent = pc.pcCode;
    renderPcStatusBadge(card.querySelector('.lk-status-slot'), pc.status);
    card.querySelector('.lk-seat').textContent = `${lab?.code ?? 'LAB'} · ${pc.seatLabel}`;
    card.querySelector('.lk-specs').textContent = `${pc.cpu} · ${pc.ram} · ${pc.storage}`;
    card.querySelector('.lk-os').textContent = pc.os;
    card.querySelector('.lk-open').textContent =
      `${openCount} open ${openCount === 1 ? 'task' : 'tasks'}`;
    card.querySelector('.lk-qr-btn').addEventListener('click', () => openQrModal(pc.id));
    return card;
  });
  $('tech-lookup-grid').replaceChildren(...lookupCards);
}

/* ==================== MODALS ==================== */

function openProfileModal() {
  if (!state.authUser || !state.profile) return;
  state.profileModalOpen = true;
  $('profile-modal-error').hidden = true;
  $('profile-fullname').value = state.profile.fullName ?? '';
  $('profile-id').value = state.profile.studentOrStaffId ?? '';
  $('profile-dept').value = state.profile.department ?? 'CSE';
  renderProfileModal();
}

function closeProfileModal() {
  state.profileModalOpen = false;
  $('profile-modal').hidden = true;
}

function renderProfileModal() {
  $('profile-modal').hidden = !state.profileModalOpen;
  if (!state.profileModalOpen) return;
  $('profile-modal-email').textContent = state.profile?.email || state.authUser?.email || '';
  $('profile-modal-role-label').textContent = ROLE_LABELS[state.activeRole] || 'Student';
}

function openComplaintModal(complaintId) {
  state.modalComplaintId = complaintId;
  $('cm-comment-error').hidden = true;
  $('detail-comment-input').value = '';
  renderComplaintModal();
}

function closeComplaintModal() {
  state.modalComplaintId = null;
  $('complaint-modal').hidden = true;
}

function renderComplaintModal() {
  const complaint = state.modalComplaintId
    ? state.complaints.find((c) => c.id === state.modalComplaintId)
    : null;
  if (!complaint || !state.authUser) {
    $('complaint-modal').hidden = true;
    return;
  }
  $('complaint-modal').hidden = false;

  const pc = getComputersById().get(complaint.computerId);
  const lab = getLabsById().get(complaint.labId);
  const canManage = state.activeRole === 'admin' || state.activeRole === 'technician';

  $('cm-ticket').textContent = complaint.ticketNumber;
  $('cm-pc-code').textContent = pc?.pcCode ?? `PC-${complaint.computerId}`;
  $('cm-lab-code').textContent = lab?.code ?? 'LAB';
  $('cm-category').textContent = complaint.category;
  $('complaint-detail-title').textContent = complaint.title;

  renderStatusBadge($('cm-status-slot'), complaint.status);
  renderPriorityBadge($('cm-priority-slot'), complaint.priority);
  $('cm-reporter').textContent = complaint.reporterName;
  $('cm-reporter-id').textContent = complaint.reporterStudentId;
  $('cm-created-at').textContent = formatRelativeTime(complaint.createdAt);
  $('cm-description').textContent = complaint.description;

  if (complaint.resolutionSummary) {
    $('cm-resolution-wrap').hidden = false;
    $('cm-resolution').textContent = complaint.resolutionSummary;
  } else {
    $('cm-resolution-wrap').hidden = true;
  }

  $('cm-manage-controls').hidden = !canManage;
  if (canManage) {
    $('detail-priority').value = complaint.priority;
    $('detail-priority').disabled = state.activeRole !== 'admin';
    populateSelect(
      $('detail-tech'),
      [
        { value: '', label: 'Unassigned' },
        ...TECHNICIAN_ROSTER.map((t) => ({ value: t.name, label: t.name })),
      ],
      complaint.assignedTechnician ?? '',
    );
    $('detail-status').value = complaint.status;
  }

  $('cm-logs-heading').textContent =
    `Maintenance & Status Timeline (${complaint.logs.length})`;
  const logNodes = complaint.logs.map((log) => {
    const el = cloneTemplate('tpl-log-item');
    el.querySelector('.log-author').textContent = log.authorName;
    el.querySelector('.log-role').textContent = log.authorRole;
    el.querySelector('.log-time').textContent = formatRelativeTime(log.createdAt);
    el.querySelector('.log-msg').textContent = log.message;
    return el;
  });
  $('cm-logs-list').replaceChildren(...logNodes);
}

function openQrModal(computerId) {
  state.modalQrComputerId = computerId;
  renderQrModal();
}

function closeQrModal() {
  state.modalQrComputerId = null;
  $('qr-modal').hidden = true;
}

function renderQrModal() {
  const pc = state.modalQrComputerId
    ? state.computers.find((c) => c.id === state.modalQrComputerId)
    : null;
  if (!pc || !state.authUser) {
    $('qr-modal').hidden = true;
    return;
  }
  $('qr-modal').hidden = false;

  const lab = getLabsById().get(pc.labId);
  $('qr-modal-lab-info').textContent =
    `${lab?.code ?? 'LAB'} · ${lab?.name ?? 'Computer Lab'}`;

  renderQrSvg($('qr-modal-svg'), pc.qrToken, 140, `QR asset tag for ${pc.pcCode}`);
  $('qr-modal-token').textContent = pc.qrToken;
  $('qr-modal-pc-code').textContent = pc.pcCode;
  renderPcStatusBadge($('qr-modal-status-slot'), pc.status);
  $('qr-modal-seat').textContent = pc.seatLabel;
  $('qr-modal-cpu').textContent = pc.cpu;
  $('qr-modal-mem').textContent = `${pc.ram} · ${pc.storage}`;
  $('qr-modal-os').textContent = pc.os;
  $('qr-modal-report-btn').hidden = state.activeRole !== 'student';

  const history = state.complaints.filter((c) => c.computerId === pc.id);
  $('qr-modal-history-heading').textContent = `Maintenance History (${history.length})`;
  if (history.length === 0) {
    $('qr-modal-history-empty').hidden = false;
    $('qr-modal-history-list').replaceChildren();
  } else {
    $('qr-modal-history-empty').hidden = true;
    const nodes = history.map((item) => {
      const el = cloneTemplate('tpl-qr-history-item');
      el.querySelector('.qh-ticket').textContent = item.ticketNumber;
      el.querySelector('.qh-category').textContent = item.category;
      el.querySelector('.qh-time').textContent = formatRelativeTime(item.createdAt);
      renderStatusBadge(el.querySelector('.qh-status-slot'), item.status);
      el.querySelector('.qh-title').textContent = item.title;
      const resEl = el.querySelector('.qh-resolution');
      if (item.resolutionSummary) {
        resEl.hidden = false;
        resEl.textContent = `Resolution: ${item.resolutionSummary}`;
      } else {
        resEl.hidden = true;
      }
      return el;
    });
    $('qr-modal-history-list').replaceChildren(...nodes);
  }
}

function renderAll() {
  renderShell();
  if (!state.authUser) return;

  if (state.activeRole === 'student') {
    renderStudentPortal();
  } else if (state.activeRole === 'admin') {
    renderAdminDashboard();
  } else if (state.activeRole === 'technician') {
    renderTechnicianWorkbench();
  }

  renderProfileModal();
  renderComplaintModal();
  renderQrModal();
}

/* ==================== CSV EXPORT ==================== */

function csvCell(value) {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function exportCsvReport() {
  const computersById = getComputersById();
  const labsById = getLabsById();
  const headers = [
    'Ticket',
    'Lab',
    'PC Code',
    'Category',
    'Priority',
    'Status',
    'Assigned Technician',
    'Reporter',
    'Student ID',
    'Title',
    'Created At',
  ];
  const rows = state.complaints.map((c) => [
    csvCell(c.ticketNumber),
    csvCell(labsById.get(c.labId)?.code ?? ''),
    csvCell(computersById.get(c.computerId)?.pcCode ?? ''),
    csvCell(c.category),
    csvCell(c.priority),
    csvCell(c.status),
    csvCell(c.assignedTechnician ?? 'Unassigned'),
    csvCell(c.reporterName),
    csvCell(c.reporterStudentId),
    csvCell(c.title),
    csvCell(c.createdAt),
  ]);
  const csv = [headers.map(csvCell).join(','), ...rows.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `labfix-maintenance-report-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

/* ==================== STATIC SELECTS & EVENT BINDINGS ==================== */

function initStaticControls() {
  populateSelect(
    $('report-category'),
    [{ value: '', label: 'Select category...' }, ...PROBLEM_CATEGORIES.map((c) => ({ value: c, label: c }))],
    '',
  );
  populateSelect(
    $('report-priority'),
    COMPLAINT_PRIORITIES.map((p) => ({
      value: p,
      label: p.charAt(0).toUpperCase() + p.slice(1),
    })),
    'medium',
  );
  populateSelect(
    $('filter-priority'),
    [
      { value: 'all', label: 'All Priorities' },
      ...COMPLAINT_PRIORITIES.map((p) => ({
        value: p,
        label: p.charAt(0).toUpperCase() + p.slice(1),
      })),
    ],
    'all',
  );
  populateSelect(
    $('filter-category'),
    [
      { value: 'all', label: 'All Categories' },
      ...PROBLEM_CATEGORIES.map((c) => ({ value: c, label: c })),
    ],
    'all',
  );
  populateSelect(
    $('new-lab-tech'),
    TECHNICIAN_ROSTER.map((t) => ({ value: t.name, label: t.name })),
    TECHNICIAN_ROSTER[0].name,
  );
  populateSelect(
    $('workbench-tech-select'),
    [
      { value: 'all', label: 'All Assigned & Open' },
      { value: 'unassigned', label: 'Unassigned Queue' },
      ...TECHNICIAN_ROSTER.map((t) => ({ value: t.name, label: t.name })),
    ],
    'all',
  );
}

function bindEvents() {
  // Login Screen
  document.querySelectorAll('#login-role-selector .login-role-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      setLoginRole(btn.dataset.role);
    });
  });

  $('login-toggle-pw').addEventListener('click', () => {
    state.loginPasswordVisible = !state.loginPasswordVisible;
    const pwInput = $('login-password');
    pwInput.type = state.loginPasswordVisible ? 'text' : 'password';
    $('login-toggle-pw').textContent = state.loginPasswordVisible ? 'Hide' : 'Show';
    $('login-toggle-pw').setAttribute(
      'aria-label',
      state.loginPasswordVisible ? 'Hide password' : 'Show password',
    );
  });

  document.querySelectorAll('.login-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const role = btn.dataset.role;
      const email = btn.dataset.email;
      if (isValidRole(role)) setLoginRole(role);
      if (email) $('login-email').value = email;
      clearLoginFormErrors();
      $('login-password').focus();
    });
  });

  $('login-email').addEventListener('blur', validateLoginEmailFieldOnly);
  $('login-email').addEventListener('input', () => {
    if (!$('err-login-email').hidden) {
      validateLoginEmailFieldOnly();
    }
    $('login-submit-error').hidden = true;
  });
  $('login-password').addEventListener('input', () => {
    if (!$('err-login-password').hidden && $('login-password').value.length >= 6) {
      $('err-login-password').hidden = true;
      $('err-login-password').textContent = '';
    }
    $('login-submit-error').hidden = true;
  });

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearLoginFormErrors();

    const email = $('login-email').value;
    const password = $('login-password').value;
    const role = state.loginRole;

    const validation = validateLoginForm({ email, password, role });
    $('err-login-role').hidden = !validation.errors.role;
    $('err-login-role').textContent = validation.errors.role ?? '';
    $('err-login-email').hidden = !validation.errors.email;
    $('err-login-email').textContent = validation.errors.email ?? '';
    $('err-login-password').hidden = !validation.errors.password;
    $('err-login-password').textContent = validation.errors.password ?? '';
    if (!validation.valid) return;

    const submitBtn = $('login-submit-btn');
    state.loginSubmitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Signing in...';

    try {
      const session = await signInWithDiuAccount({ email, password, role });
      state.authUser = session.user;
      state.profile = session.user;
      state.activeRole = session.user.role;
      state.activeView = getDefaultViewForRole(session.user.role);
      state.createdTicket = null;
      state.qrMessage = null;
      $('login-password').value = '';
      state.loginPasswordVisible = false;
      $('login-password').type = 'password';
      $('login-toggle-pw').textContent = 'Show';
      await loadCloudWorkspace();
    } catch (err) {
      $('login-submit-error').hidden = false;
      $('login-submit-error').textContent =
        err instanceof Error ? err.message : 'Unable to sign in. Please check your credentials.';
    } finally {
      state.loginSubmitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = `Sign in as ${ROLE_LABELS[state.loginRole] || 'Student'}`;
    }
  });

  // Header
  $('topbar-logout-btn').addEventListener('click', () => handleLogout());

  $('notifications-toggle-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    state.notificationsOpen = !state.notificationsOpen;
    renderNotifications();
  });
  $('notifications-close-btn').addEventListener('click', () => {
    state.notificationsOpen = false;
    renderNotifications();
  });
  document.addEventListener('click', (e) => {
    if (!state.notificationsOpen) return;
    const popover = $('notifications-popover');
    const toggleBtn = $('notifications-toggle-btn');
    if (popover.contains(e.target) || toggleBtn.contains(e.target)) return;
    state.notificationsOpen = false;
    renderNotifications();
  });
  $('mark-all-read-btn').addEventListener('click', () => void markAllNotificationsRead());

  $('banner-error-dismiss').addEventListener('click', () => setBannerError(null));
  $('open-profile-btn').addEventListener('click', openProfileModal);

  // Student Portal
  $('student-goto-complaints-btn').addEventListener('click', () =>
    selectView('student:my-complaints'),
  );
  $('student-new-issue-btn').addEventListener('click', () => selectView('student:report'));
  $('student-view-all-tickets-btn').addEventListener('click', () =>
    selectView('student:my-complaints'),
  );
  $('student-inspect-created-btn').addEventListener('click', () => {
    if (state.createdTicket) openComplaintModal(state.createdTicket.id);
  });

  $('simulate-qr-btn').addEventListener('click', () => handleQrLookup('LABFIX:AB1-101-PC05'));
  $('qr-find-btn').addEventListener('click', () => handleQrLookup());
  $('qr-lookup-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleQrLookup();
    }
  });
  $('student-open-selected-qr-btn').addEventListener('click', () => {
    if (state.studentComputerId) openQrModal(Number(state.studentComputerId));
  });

  $('report-lab-input').addEventListener('input', (e) => {
    const val = e.target.value;
    state.studentLabInput = val;
    const normalizedLab = normalizeLabCode(val);
    if (normalizedLab) {
      $('err-report-lab').hidden = true;
    }
    const matchLab = state.labs.find((l) => normalizeLabCode(l.code) === normalizedLab);
    if (matchLab) {
      state.studentLabId = matchLab.id;
      if (state.studentPcNumber) {
        const targetPc = state.computers.find(
          (pc) => pc.labId === matchLab.id && matchesPcNumber(pc.pcCode, state.studentPcNumber),
        );
        state.studentComputerId = targetPc ? targetPc.id : '';
      } else {
        state.studentComputerId = '';
      }
    } else {
      state.studentComputerId = '';
    }
    renderStudentPortal();
  });
  $('report-pc-select').addEventListener('change', (e) => {
    const pcNum = e.target.value;
    state.studentPcNumber = pcNum;
    if (pcNum) {
      $('err-report-pc').hidden = true;
    }
    const normalizedLab = normalizeLabCode(state.studentLabInput);
    const matchLab = state.labs.find((l) => normalizeLabCode(l.code) === normalizedLab);
    if (!pcNum) {
      state.studentComputerId = '';
    } else if (matchLab) {
      const targetPc = state.computers.find(
        (pc) => pc.labId === matchLab.id && matchesPcNumber(pc.pcCode, pcNum),
      );
      state.studentComputerId = targetPc ? targetPc.id : '';
    } else {
      state.studentComputerId = '';
    }
    renderStudentPortal();
  });

  $('student-report-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitErr = $('report-submit-error');
    submitErr.hidden = true;
    state.createdTicket = null;

    const reporterName = $('report-name').value;
    const reporterStudentId = $('report-student-id').value;
    const category = $('report-category').value;
    const priority = $('report-priority').value;
    const title = $('report-title').value;
    const description = $('report-description').value;

    const labCode = normalizeLabCode($('report-lab-input').value);
    const pcNumber = $('report-pc-select').value;

    const validation = validateComplaintSubmission({
      labCode,
      pcNumber,
      category,
      priority,
      title,
      description,
      reporterName,
      reporterStudentId,
    });

    const errMap = [
      ['err-report-name', validation.errors.reporterName],
      ['err-report-student-id', validation.errors.reporterStudentId],
      ['err-report-lab', validation.errors.labId],
      ['err-report-pc', validation.errors.computerId],
      ['err-report-category', validation.errors.category],
      ['err-report-title', validation.errors.title],
      ['err-report-description', validation.errors.description],
    ];
    for (const [id, msg] of errMap) {
      $(id).hidden = !msg;
      $(id).textContent = msg ?? '';
    }
    if (!validation.valid) return;

    const btn = $('report-submit-btn');
    btn.disabled = true;
    btn.textContent = 'Submitting Complaint...';
    try {
      const created = await submitComplaint({
        labCode,
        pcNumber,
        category,
        priority,
        title: title.trim(),
        description: description.trim(),
        reporterName: reporterName.trim(),
        reporterStudentId: reporterStudentId.trim(),
      });
      state.createdTicket = created;
      state.studentLabId = created.labId;
      state.studentComputerId = created.computerId;
      state.studentLabInput = getLabsById().get(created.labId)?.code ?? labCode;
      state.studentPcNumber = pcNumber;
      $('report-title').value = '';
      $('report-description').value = '';
      $('report-category').value = '';
      $('report-priority').value = 'medium';
      renderAll();
    } catch (err) {
      submitErr.hidden = false;
      submitErr.textContent = err instanceof Error ? err.message : 'Failed to submit complaint.';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Submit Complaint';
    }
  });

  document.querySelectorAll('#student-status-filters .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.studentStatusFilter = btn.dataset.status;
      renderStudentPortal();
    });
  });
  $('student-lab-filter').addEventListener('input', (e) => {
    state.studentLabFilter = e.target.value;
    renderStudentPortal();
  });
  $('student-complaint-search').addEventListener('input', (e) => {
    state.studentSearch = e.target.value;
    renderStudentPortal();
  });
  $('student-reset-filters-btn').addEventListener('click', () => {
    state.studentStatusFilter = 'all';
    state.studentLabFilter = '';
    state.studentSearch = '';
    $('student-lab-filter').value = '';
    $('student-complaint-search').value = '';
    renderStudentPortal();
  });

  // Admin Dashboard
  $('admin-export-csv-btn').addEventListener('click', exportCsvReport);
  $('admin-goto-queue-btn').addEventListener('click', () => selectView('admin:queue'));
  $('admin-overview-lab-filter').addEventListener('input', (e) => {
    state.adminOverviewLabFilter = e.target.value;
    renderAdminDashboard();
  });

  document.querySelectorAll('#admin-status-filters .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.adminStatusFilter = btn.dataset.status;
      renderAdminDashboard();
    });
  });
  $('admin-queue-search').addEventListener('input', (e) => {
    state.adminSearch = e.target.value;
    renderAdminDashboard();
  });
  $('filter-lab').addEventListener('input', (e) => {
    state.adminLabFilter = e.target.value;
    renderAdminDashboard();
  });
  $('filter-priority').addEventListener('change', (e) => {
    state.adminPriorityFilter = e.target.value;
    renderAdminDashboard();
  });
  $('filter-category').addEventListener('change', (e) => {
    state.adminCategoryFilter = e.target.value;
    renderAdminDashboard();
  });
  $('admin-clear-filters-btn').addEventListener('click', () => {
    state.adminSearch = '';
    state.adminStatusFilter = 'all';
    state.adminLabFilter = '';
    state.adminPriorityFilter = 'all';
    state.adminCategoryFilter = 'all';
    $('admin-queue-search').value = '';
    $('filter-lab').value = '';
    $('filter-priority').value = 'all';
    $('filter-category').value = 'all';
    renderAdminDashboard();
  });

  function clearAddLabErrors() {
    for (const id of ['err-lab-code', 'err-lab-name', 'err-lab-capacity', 'err-lab-form']) {
      $(id).hidden = true;
      $(id).textContent = '';
    }
  }

  function clearAddPcErrors() {
    for (const id of [
      'err-pc-lab',
      'err-pc-number',
      'err-pc-seat',
      'err-pc-cpu',
      'err-pc-mem',
      'err-pc-os',
      'err-pc-form',
    ]) {
      $(id).hidden = true;
      $(id).textContent = '';
    }
  }

  $('toggle-add-lab-btn').addEventListener('click', () => {
    clearAddLabErrors();
    state.showAddLab = !state.showAddLab;
    state.showAddComputer = false;
    renderAdminDashboard();
  });
  $('cancel-add-lab-btn').addEventListener('click', () => {
    clearAddLabErrors();
    state.showAddLab = false;
    renderAdminDashboard();
  });
  $('toggle-add-pc-btn').addEventListener('click', () => {
    clearAddPcErrors();
    state.showAddComputer = !state.showAddComputer;
    state.showAddLab = false;
    renderAdminDashboard();
  });
  $('cancel-add-pc-btn').addEventListener('click', () => {
    clearAddPcErrors();
    state.showAddComputer = false;
    renderAdminDashboard();
  });

  $('add-lab-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('new-lab-code').value.trim();
    const name = $('new-lab-name').value.trim();
    const capacity = Number($('new-lab-capacity').value);
    const leadTechnicianName = $('new-lab-tech').value;

    const validation = validateLabForm(
      { code, name, capacity, leadTechnicianName },
      state.labs,
    );
    $('err-lab-code').hidden = !validation.errors.code;
    $('err-lab-code').textContent = validation.errors.code ?? '';
    $('err-lab-name').hidden = !validation.errors.name;
    $('err-lab-name').textContent = validation.errors.name ?? '';
    $('err-lab-capacity').hidden = !validation.errors.capacity;
    $('err-lab-capacity').textContent = validation.errors.capacity ?? '';
    $('err-lab-form').hidden = !validation.errors.leadTechnicianName;
    $('err-lab-form').textContent = validation.errors.leadTechnicianName ?? '';
    if (!validation.valid) return;

    const formattedCode = validation.formattedCode;
    const building = formattedCode.split(/[\s\-–]+/)[0]?.trim().toUpperCase() || 'AB4';
    const btn = $('save-lab-btn');
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      await createLab({ code: formattedCode, name, building, capacity, leadTechnicianName });
      $('new-lab-code').value = '';
      $('new-lab-name').value = '';
      $('new-lab-capacity').value = '30';
      clearAddLabErrors();
      state.showAddLab = false;
      renderAll();
    } catch (err) {
      $('err-lab-form').hidden = false;
      $('err-lab-form').textContent =
        err instanceof Error ? err.message : 'Failed to create laboratory.';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Laboratory';
    }
  });

  $('add-pc-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pcNumber = $('new-pc-number').value;
    const labCode = $('new-pc-lab').value.trim();
    const seatLabel = $('new-pc-seat').value;
    const cpu = $('new-pc-cpu').value;
    const ram = $('new-pc-ram').value;
    const storage = $('new-pc-storage').value;
    const os = $('new-pc-os').value;

    const validation = validateComputerForm(
      { pcNumber, labCode, seatLabel, cpu, ram, storage, os },
      state.computers,
    );
    $('err-pc-lab').hidden = !validation.errors.labCode;
    $('err-pc-lab').textContent = validation.errors.labCode ?? '';
    $('err-pc-number').hidden = !(validation.errors.pcNumber || validation.errors.pcCode);
    $('err-pc-number').textContent =
      validation.errors.pcNumber || validation.errors.pcCode || '';
    $('err-pc-seat').hidden = !validation.errors.seatLabel;
    $('err-pc-seat').textContent = validation.errors.seatLabel ?? '';
    $('err-pc-cpu').hidden = !validation.errors.cpu;
    $('err-pc-cpu').textContent = validation.errors.cpu ?? '';
    const memError = validation.errors.ram || validation.errors.storage || '';
    $('err-pc-mem').hidden = !memError;
    $('err-pc-mem').textContent = memError;
    $('err-pc-os').hidden = !validation.errors.os;
    $('err-pc-os').textContent = validation.errors.os ?? '';
    $('err-pc-form').hidden = true;
    if (!validation.valid) return;

    const pcCode = validation.pcCode;
    const qrToken = validation.qrToken;

    const btn = $('save-pc-btn');
    btn.disabled = true;
    btn.textContent = 'Registering...';
    try {
      await createComputer({
        pcCode,
        pcNumber,
        labCode: validation.labCode,
        qrToken,
        seatLabel,
        cpu,
        ram,
        storage,
        os,
      });
      $('new-pc-lab').value = '';
      $('new-pc-seat').value = '';
      clearAddPcErrors();
      state.showAddComputer = false;
      renderAll();
    } catch (err) {
      $('err-pc-form').hidden = false;
      $('err-pc-form').textContent =
        err instanceof Error ? err.message : 'Failed to register workstation.';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Register Workstation';
    }
  });

  $('asset-lab-filter').addEventListener('input', (e) => {
    state.assetLabFilter = e.target.value;
    renderAdminDashboard();
  });

  // Technician Workbench
  $('workbench-tech-select').addEventListener('change', (e) => {
    state.techFilter = e.target.value;
    renderTechnicianWorkbench();
  });
  document.querySelectorAll('#workbench-status-filters .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.wbStatusFilter = btn.dataset.status;
      renderTechnicianWorkbench();
    });
  });
  $('workbench-lab-filter').addEventListener('input', (e) => {
    state.wbLabFilter = e.target.value;
    renderTechnicianWorkbench();
  });
  $('workbench-search').addEventListener('input', (e) => {
    state.wbSearch = e.target.value;
    renderTechnicianWorkbench();
  });
  $('tech-lookup-lab-filter').addEventListener('input', (e) => {
    state.techLookupLabFilter = e.target.value;
    renderTechnicianWorkbench();
  });
  $('wb-open-qr-btn').addEventListener('click', () => {
    const active = state.complaints.find((c) => c.id === state.selectedWbComplaintId);
    if (active) openQrModal(active.computerId);
  });

  async function transitionWorkbenchStatus(nextStatus) {
    const active = state.complaints.find((c) => c.id === state.selectedWbComplaintId);
    if (!active) return;
    const resolutionText = $('workbench-resolution-input').value;
    const errEl = $('wb-action-error');
    if (nextStatus === 'resolved' && resolutionText.trim().length < 8) {
      errEl.hidden = false;
      errEl.textContent =
        'Enter a clear resolution summary (at least 8 characters) before closing this ticket.';
      return;
    }
    errEl.hidden = true;
    await updateComplaint(active.id, {
      status: nextStatus,
      assignedTechnician:
        active.assignedTechnician ??
        (state.techFilter !== 'all' && state.techFilter !== 'unassigned'
          ? state.techFilter
          : TECHNICIAN_ROSTER[0].name),
      resolutionSummary: nextStatus === 'resolved' ? resolutionText.trim() : null,
    });
  }

  $('wb-start-repair-btn').addEventListener('click', () => {
    void transitionWorkbenchStatus('in_progress').catch((err) => {
      $('wb-action-error').hidden = false;
      $('wb-action-error').textContent =
        err instanceof Error ? err.message : 'Failed to update status.';
    });
  });
  $('wb-mark-resolved-btn').addEventListener('click', () => {
    void transitionWorkbenchStatus('resolved').catch((err) => {
      $('wb-action-error').hidden = false;
      $('wb-action-error').textContent =
        err instanceof Error ? err.message : 'Failed to update status.';
    });
  });
  $('wb-reopen-btn').addEventListener('click', () => {
    void transitionWorkbenchStatus('in_progress').catch((err) => {
      $('wb-action-error').hidden = false;
      $('wb-action-error').textContent =
        err instanceof Error ? err.message : 'Failed to update status.';
    });
  });

  $('wb-comment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const active = state.complaints.find((c) => c.id === state.selectedWbComplaintId);
    if (!active) return;
    const input = $('workbench-comment-input');
    const errEl = $('wb-action-error');
    if (!input.value.trim()) {
      errEl.hidden = false;
      errEl.textContent = 'Enter diagnostic notes or parts replaced before posting.';
      return;
    }
    errEl.hidden = true;
    const btn = $('wb-post-note-btn');
    btn.disabled = true;
    try {
      await updateComplaint(active.id, { comment: input.value.trim() });
      input.value = '';
    } catch (err) {
      errEl.hidden = false;
      errEl.textContent = err instanceof Error ? err.message : 'Failed to add repair note.';
    } finally {
      btn.disabled = false;
    }
  });

  // Profile Modal
  $('profile-modal-close').addEventListener('click', closeProfileModal);
  $('profile-modal-cancel').addEventListener('click', closeProfileModal);
  $('profile-modal').addEventListener('click', (e) => {
    if (e.target === $('profile-modal')) closeProfileModal();
  });
  $('profile-modal-logout-btn').addEventListener('click', () => handleLogout());
  $('profile-modal-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fullName = $('profile-fullname').value.trim();
    const studentOrStaffId = $('profile-id').value.trim();
    const department = $('profile-dept').value.trim() || 'CSE';
    const errEl = $('profile-modal-error');

    if (!fullName) {
      errEl.hidden = false;
      errEl.textContent = 'Full name is required.';
      return;
    }
    if (!studentOrStaffId) {
      errEl.hidden = false;
      errEl.textContent = 'Student or Staff ID is required.';
      return;
    }
    errEl.hidden = true;
    const btn = $('profile-modal-save');
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      await saveProfile({ fullName, studentOrStaffId, department });
      closeProfileModal();
    } catch (err) {
      errEl.hidden = false;
      errEl.textContent = err instanceof Error ? err.message : 'Failed to save profile.';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Profile';
    }
  });

  // Complaint Modal
  $('complaint-modal-close').addEventListener('click', closeComplaintModal);
  $('complaint-modal').addEventListener('click', (e) => {
    if (e.target === $('complaint-modal')) closeComplaintModal();
  });
  $('detail-priority').addEventListener('change', (e) => {
    if (state.modalComplaintId && state.activeRole === 'admin') {
      $('cm-comment-error').hidden = true;
      void updateComplaint(state.modalComplaintId, { priority: e.target.value }).catch((err) => {
        $('cm-comment-error').hidden = false;
        $('cm-comment-error').textContent =
          err instanceof Error ? err.message : 'Failed to update priority.';
        renderComplaintModal();
      });
    }
  });
  $('detail-tech').addEventListener('change', (e) => {
    if (state.modalComplaintId && (state.activeRole === 'admin' || state.activeRole === 'technician')) {
      $('cm-comment-error').hidden = true;
      void updateComplaint(state.modalComplaintId, {
        assignedTechnician: e.target.value || null,
      }).catch((err) => {
        $('cm-comment-error').hidden = false;
        $('cm-comment-error').textContent =
          err instanceof Error ? err.message : 'Failed to assign technician.';
        renderComplaintModal();
      });
    }
  });
  $('detail-status').addEventListener('change', (e) => {
    if (!state.modalComplaintId || (state.activeRole !== 'admin' && state.activeRole !== 'technician')) return;
    $('cm-comment-error').hidden = true;
    const complaint = state.complaints.find((c) => c.id === state.modalComplaintId);
    const next = e.target.value;
    void updateComplaint(state.modalComplaintId, {
      status: next,
      resolutionSummary:
        next === 'resolved'
          ? complaint?.resolutionSummary?.trim() || 'Issue verified and fixed on workstation.'
          : null,
    }).catch((err) => {
      $('cm-comment-error').hidden = false;
      $('cm-comment-error').textContent =
        err instanceof Error ? err.message : 'Failed to update status.';
      renderComplaintModal();
    });
  });
  $('cm-comment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.modalComplaintId) return;
    const input = $('detail-comment-input');
    const errEl = $('cm-comment-error');
    if (!input.value.trim()) {
      errEl.hidden = false;
      errEl.textContent = 'Enter a comment before posting.';
      return;
    }
    errEl.hidden = true;
    const btn = $('cm-comment-submit');
    btn.disabled = true;
    btn.textContent = 'Posting...';
    try {
      await updateComplaint(state.modalComplaintId, { comment: input.value.trim() });
      input.value = '';
    } catch (err) {
      errEl.hidden = false;
      errEl.textContent = err instanceof Error ? err.message : 'Could not post comment.';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Post Note';
    }
  });

  // QR Modal
  $('qr-modal-close').addEventListener('click', closeQrModal);
  $('qr-modal').addEventListener('click', (e) => {
    if (e.target === $('qr-modal')) closeQrModal();
  });
  $('qr-modal-print-btn').addEventListener('click', () => window.print());
  $('qr-modal-report-btn').addEventListener('click', () => {
    if (state.activeRole !== 'student') return;
    const pc = state.modalQrComputerId
      ? state.computers.find((c) => c.id === state.modalQrComputerId)
      : null;
    if (pc) {
      state.activeView = 'student:report';
      state.studentLabId = pc.labId;
      state.studentLabInput = getLabsById().get(pc.labId)?.code ?? '';
      state.studentPcNumber = extractPcNumberFromCode(pc.pcCode);
      state.studentComputerId = pc.id;
      $('err-report-lab').hidden = true;
      $('err-report-pc').hidden = true;
      state.qrMessage = {
        type: 'success',
        text: `Selected ${pc.pcCode} (${pc.seatLabel}).`,
      };
      closeQrModal();
      renderAll();
    }
  });

  // Escape closes active modal or notifications popover
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (state.modalQrComputerId !== null) closeQrModal();
    else if (state.modalComplaintId !== null) closeComplaintModal();
    else if (state.profileModalOpen) closeProfileModal();
    else if (state.notificationsOpen) {
      state.notificationsOpen = false;
      renderNotifications();
    }
  });
}

/* ==================== BOOTSTRAP ==================== */

initStaticControls();
bindEvents();
setLoginRole(state.loginRole);

const session = getActiveSession();
if (session?.user && isAllowedDiuEmail(session.user.email) && isValidRole(session.user.role)) {
  state.authUser = session.user;
  state.profile = session.user;
  state.activeRole = session.user.role;
  state.activeView = getDefaultViewForRole(session.user.role);
  state.authReady = true;
  renderAll();
  void loadCloudWorkspace();
} else {
  logOut();
  state.authUser = null;
  state.authReady = true;
  renderAll();
}
