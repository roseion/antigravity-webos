(function () {
  // Compute base path dynamically so the app works at "/" and behind "/webos/"
  const BASE = window.location.pathname.replace(/\/[^/]*$/, '');

  const MODE_LABELS = {
    default: '默认（需确认）',
    'accept-edits': '自动允许编辑',
    plan: '规划模式',
  };

  const THOUGHT_LABELS = {
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '极高 (Extra)',
  };

  const PERM_LABELS = {
    allow_once: '允许本次',
    allow_always: '始终允许',
    reject_once: '拒绝',
    reject_always: '始终拒绝',
  };

  const TOOL_STATUS_LABELS = {
    pending: '等待中',
    in_progress: '执行中',
    completed: '已完成',
    failed: '失败',
  };

  function loadCollapsedProjects() {
    try {
      const raw = localStorage.getItem('webos_collapsed_projects');
      const arr = JSON.parse(raw || '[]');
      return new Set(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  }

  function saveCollapsedProjects(set) {
    try {
      localStorage.setItem('webos_collapsed_projects', JSON.stringify([...set]));
    } catch {
      // ignore storage quota errors
    }
  }

  function loadHudState() {
    const defaultOpen = window.innerWidth >= 1024;
    const defaults = {
      open: true,
      minimized: !defaultOpen,
      tab: 'quota',
      dock: 'right',
      x: null,
      y: 72,
    };
    try {
      const raw = localStorage.getItem('webos_hud_state');
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return { ...defaults, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch {
      return defaults;
    }
  }

  function saveHudState(hud) {
    try {
      localStorage.setItem('webos_hud_state', JSON.stringify(hud));
    } catch {
      // ignore
    }
  }

  function loadShowSystemProject() {
    try {
      return localStorage.getItem('webos_show_system_project') === '1';
    } catch {
      return false;
    }
  }

  const SKINS = [
    { id: 'classic', name: '经典清爽', desc: '蓝白极简 · 默认风格' },
    { id: 'aurora', name: '极光毛玻璃', desc: '渐变氛围 · 半透磨砂' },
    { id: 'paper', name: '暖纸书卷', desc: '低蓝光暖底 · 纸感阅读' },
    { id: 'forest', name: '森系薄荷', desc: '鼠尾草绿 · 清新柔和' },
    { id: 'sunset', name: '落日微醺', desc: '珊瑚柔粉 · 暖调渐变' },
    { id: 'cyber', name: '极客霓虹', desc: '网格终端 · 霓虹硬朗' },
    { id: 'wechat', name: '微信气泡', desc: '经典绿气泡 · 熟悉手感' },
    { id: 'win98', name: 'Windows 98', desc: '复古蓝灰 · 3D 拟物' },
  ];

  function loadThemePref() {
    try {
      const v = localStorage.getItem('webos_theme');
      if (v === 'light' || v === 'dark' || v === 'auto') return v;
    } catch {}
    return 'light';
  }

  function loadSkinPref() {
    try {
      const v = localStorage.getItem('webos_skin');
      if (SKINS.some((s) => s.id === v)) return v;
    } catch {}
    return 'classic';
  }

  function loadTopbarCompact() {
    try {
      return localStorage.getItem('webos_topbar_compact') === '1';
    } catch {
      return false;
    }
  }

  function saveTopbarCompact(compact) {
    try {
      localStorage.setItem('webos_topbar_compact', compact ? '1' : '0');
    } catch {
      // ignore
    }
  }

  const state = {
    workspaces: [],
    defaultCwd: '',
    uiConfig: {
      homeDir: '',
      workspaceRoot: '',
      uploadsDir: '',
      exportsDir: '',
      hasGdrive: false,
      gdriveDir: '',
      exportsPublicUrl: '',
      uploadMode: 'builtin',
      projectDir: '',
      projectName: 'WebOS',
    },
    sessions: [],
    sessionSearch: '',
    collapsedProjects: loadCollapsedProjects(),
    showSystemProject: loadShowSystemProject(),
    themePref: loadThemePref(),
    skinPref: loadSkinPref(),
    topbarCompact: loadTopbarCompact(),
    recentProjectPath: '',
    currentSessionId: null,
    currentSession: null, // { sessionId, cwd, title, models, modes, configOptions, running, autoApprove, messages, pendingPermissions, stats }
    ws: null,
    wsRetryMs: 1000,
    wsTimer: null,
    toastTimer: null,
    browseRoot: 'workspace',
    browseSub: '',
    browseDisplayPath: '',
    hud: loadHudState(),
    quotaData: null,
    hudQuotaTimer: null,
    orchFamilies: [],
    pendingAttachments: [],
  };

  const el = {
    authView: document.getElementById('auth-view'),
    authUnconfigured: document.getElementById('auth-unconfigured'),
    authRecheckBtn: document.getElementById('auth-recheck-btn'),
    authLoginForm: document.getElementById('auth-login-form'),
    authPasswordInput: document.getElementById('auth-password-input'),
    authError: document.getElementById('auth-error'),
    authSubmitBtn: document.getElementById('auth-submit-btn'),

    appView: document.getElementById('app-view'),
    sidebar: document.getElementById('sidebar'),
    sidebarBackdrop: document.getElementById('sidebar-backdrop'),
    topbar: document.getElementById('topbar'),
    topbarToggleBtn: document.getElementById('topbar-toggle-btn'),
    mobileMenuBtn: document.getElementById('mobile-menu-btn'),
    connDot: document.getElementById('conn-dot'),
    connText: document.getElementById('conn-text'),

    newProjectBtn: document.getElementById('new-project-btn'),
    newSessionBtn: document.getElementById('new-session-btn'),
    workspaceSelect: document.getElementById('workspace-select'),
    refreshSessionsBtn: document.getElementById('refresh-sessions-btn'),
    sessionSearchInput: document.getElementById('session-search-input'),
    sessionsList: document.getElementById('sessions-list'),
    openUsageBtn: document.getElementById('open-usage-btn'),
    topbarFilesBtn: document.getElementById('topbar-files-btn'),
    topbarHudBtn: document.getElementById('topbar-hud-btn'),
    topbarUsageBtn: document.getElementById('topbar-usage-btn'),
    topbarThemeBtn: document.getElementById('topbar-theme-btn'),
    topbarInstallBtn: document.getElementById('topbar-install-btn'),
    topbarSettingsBtn: document.getElementById('topbar-settings-btn'),
    exportSessionBtn: document.getElementById('export-session-btn'),
    emptyNewProjectBtn: document.getElementById('empty-new-project-btn'),
    emptyNewBtn: document.getElementById('empty-new-btn'),
    emptyHistoryBtn: document.getElementById('empty-history-btn'),
    emptyFilesBtn: document.getElementById('empty-files-btn'),
    emptyUsageBtn: document.getElementById('empty-usage-btn'),
    emptySettingsBtn: document.getElementById('empty-settings-btn'),
    emptyDefaultCwd: document.getElementById('empty-default-cwd'),
    logoutBtn: document.getElementById('logout-btn'),

    currentTitle: document.getElementById('current-title'),
    currentCwd: document.getElementById('current-cwd'),
    controlsBar: document.getElementById('controls-bar'),
    modelSelect: document.getElementById('model-select'),
    topbarOrchBtn: document.getElementById('topbar-orch-btn'),
    thoughtControl: document.getElementById('thought-control'),
    thoughtSelect: document.getElementById('thought-select'),
    modeSelect: document.getElementById('mode-select'),
    autoApproveToggle: document.getElementById('auto-approve-toggle'),

    toastBar: document.getElementById('toast-bar'),
    messagesArea: document.getElementById('messages-area'),
    emptyState: document.getElementById('empty-state'),
    messagesList: document.getElementById('messages-list'),
    permissionArea: document.getElementById('permission-area'),

    composerAttachments: document.getElementById('composer-attachments'),
    chatFileInput: document.getElementById('chat-file-input'),
    chatUploadBtn: document.getElementById('chat-upload-btn'),
    promptInput: document.getElementById('prompt-input'),
    sendBtn: document.getElementById('send-btn'),
    stopBtn: document.getElementById('stop-btn'),

    usageModal: document.getElementById('usage-modal'),
    usageBody: document.getElementById('usage-body'),
    closeUsageBtn: document.getElementById('close-usage-btn'),
    closeUsageBtn2: document.getElementById('close-usage-btn-2'),
    refreshUsageBtn: document.getElementById('refresh-usage-btn'),

    filesModal: document.getElementById('files-modal'),
    closeFilesBtn: document.getElementById('close-files-btn'),
    closeFilesBtn2: document.getElementById('close-files-btn-2'),
    tabUploadsBtn: document.getElementById('tab-uploads-btn'),
    tabExportsBtn: document.getElementById('tab-exports-btn'),
    tabGdriveBtn: document.getElementById('tab-gdrive-btn'),
    tabWorkspaceBtn: document.getElementById('tab-workspace-btn'),
    paneUploads: document.getElementById('pane-uploads'),
    paneExports: document.getElementById('pane-exports'),
    paneBrowse: document.getElementById('pane-browse'),
    browseBreadcrumbs: document.getElementById('browse-breadcrumbs'),
    browseInsertDirBtn: document.getElementById('browse-insert-dir-btn'),
    refreshBrowseBtn: document.getElementById('refresh-browse-btn'),
    browseNotice: document.getElementById('browse-notice'),
    browseList: document.getElementById('browse-list'),
    refreshUploadsBtn: document.getElementById('refresh-uploads-btn'),
    uploadsDirLabel: document.getElementById('uploads-dir-label'),
    uploadDropzone: document.getElementById('upload-dropzone'),
    modalFileInput: document.getElementById('modal-file-input'),
    uploadProgressText: document.getElementById('upload-progress-text'),
    uploadsList: document.getElementById('uploads-list'),
    refreshExportsBtn: document.getElementById('refresh-exports-btn'),
    exportsDirLabel: document.getElementById('exports-dir-label'),
    exportsPublicLink: document.getElementById('exports-public-link'),
    exportsList: document.getElementById('exports-list'),

    previewModal: document.getElementById('preview-modal'),
    previewTitle: document.getElementById('preview-title'),
    previewImg: document.getElementById('preview-img'),
    previewOpenLink: document.getElementById('preview-open-link'),
    closePreviewBtn: document.getElementById('close-preview-btn'),
    closePreviewBtn2: document.getElementById('close-preview-btn-2'),

    exportModal: document.getElementById('export-modal'),
    closeExportBtn: document.getElementById('close-export-btn'),
    closeExportBtn2: document.getElementById('close-export-btn-2'),
    exportDownloadBtn: document.getElementById('export-download-btn'),
    exportSaveBtn: document.getElementById('export-save-btn'),
    exportResultMsg: document.getElementById('export-result-msg'),

    settingsModal: document.getElementById('settings-modal'),
    closeSettingsBtn: document.getElementById('close-settings-btn'),
    closeSettingsBtn2: document.getElementById('close-settings-btn-2'),
    tabSysStatusBtn: document.getElementById('tab-sys-status-btn'),
    tabSysModelsBtn: document.getElementById('tab-sys-models-btn'),
    tabSysRemoteBtn: document.getElementById('tab-sys-remote-btn'),
    tabSysPasswdBtn: document.getElementById('tab-sys-passwd-btn'),
    tabSysToolsBtn: document.getElementById('tab-sys-tools-btn'),
    paneSysStatus: document.getElementById('pane-sys-status'),
    paneSysModels: document.getElementById('pane-sys-models'),
    paneSysRemote: document.getElementById('pane-sys-remote'),
    paneSysPasswd: document.getElementById('pane-sys-passwd'),
    paneSysTools: document.getElementById('pane-sys-tools'),
    rcStatusBadge: document.getElementById('rc-status-badge'),
    rcRefreshBtn: document.getElementById('rc-refresh-btn'),
    rcMetaText: document.getElementById('rc-meta-text'),
    rcNameInput: document.getElementById('rc-name-input'),
    rcStartBtn: document.getElementById('rc-start-btn'),
    rcStopBtn: document.getElementById('rc-stop-btn'),
    rcMsg: document.getElementById('rc-msg'),
    orchRefreshBtn: document.getElementById('orch-refresh-btn'),
    orchPlannerSelect: document.getElementById('orch-planner-select'),
    orchPlannerSliderWrap: document.getElementById('orch-planner-slider-wrap'),
    orchPlannerSlider: document.getElementById('orch-planner-slider'),
    orchPlannerLevelLabel: document.getElementById('orch-planner-level-label'),
    orchPlannerTicks: document.getElementById('orch-planner-ticks'),
    orchExecutorSelect: document.getElementById('orch-executor-select'),
    orchExecutorSliderWrap: document.getElementById('orch-executor-slider-wrap'),
    orchExecutorSlider: document.getElementById('orch-executor-slider'),
    orchExecutorLevelLabel: document.getElementById('orch-executor-level-label'),
    orchExecutorTicks: document.getElementById('orch-executor-ticks'),
    orchDefaultNewChat: document.getElementById('orch-default-new-chat'),
    orchSaveBtn: document.getElementById('orch-save-btn'),
    orchMsg: document.getElementById('orch-msg'),
    apikeyProviderBadge: document.getElementById('apikey-provider-badge'),
    apikeyStatusText: document.getElementById('apikey-status-text'),
    apikeyInput: document.getElementById('apikey-input'),
    apikeySaveBtn: document.getElementById('apikey-save-btn'),
    apikeyClearBtn: document.getElementById('apikey-clear-btn'),
    providerAccountBtn: document.getElementById('provider-account-btn'),
    providerGeminiBtn: document.getElementById('provider-gemini-btn'),
    apikeyMsg: document.getElementById('apikey-msg'),
    refreshSysStatusBtn: document.getElementById('refresh-sys-status-btn'),
    sysStatusBody: document.getElementById('sys-status-body'),
    themeLightBtn: document.getElementById('theme-light-btn'),
    themeDarkBtn: document.getElementById('theme-dark-btn'),
    themeAutoBtn: document.getElementById('theme-auto-btn'),
    settingsSkinGrid: document.getElementById('settings-skin-grid'),
    appearancePopover: document.getElementById('appearance-popover'),
    closeAppearancePopBtn: document.getElementById('close-appearance-pop-btn'),
    popThemeLightBtn: document.getElementById('pop-theme-light-btn'),
    popThemeDarkBtn: document.getElementById('pop-theme-dark-btn'),
    popThemeAutoBtn: document.getElementById('pop-theme-auto-btn'),
    popCurrentSkinName: document.getElementById('pop-current-skin-name'),
    popSkinGrid: document.getElementById('pop-skin-grid'),
    pwaStatusBadge: document.getElementById('pwa-status-badge'),
    pwaStatusDesc: document.getElementById('pwa-status-desc'),
    pwaInstallBtn: document.getElementById('pwa-install-btn'),
    toggleShowWebosProject: document.getElementById('toggle-show-webos-project'),
    sysProjectNameLabel: document.getElementById('sys-project-name-label'),
    changePasswdForm: document.getElementById('change-passwd-form'),
    curPasswdInput: document.getElementById('cur-passwd-input'),
    newPasswdInput: document.getElementById('new-passwd-input'),
    confirmPasswdInput: document.getElementById('confirm-passwd-input'),
    changePasswdMsg: document.getElementById('change-passwd-msg'),
    changePasswdSubmit: document.getElementById('change-passwd-submit'),
    refreshSysToolsBtn: document.getElementById('refresh-sys-tools-btn'),
    sysToolsBody: document.getElementById('sys-tools-body'),

    newProjectModal: document.getElementById('new-project-modal'),
    newProjectForm: document.getElementById('new-project-form'),
    newProjectNameInput: document.getElementById('new-project-name-input'),
    newProjectPathPreview: document.getElementById('new-project-path-preview'),
    newProjectAutoChat: document.getElementById('new-project-auto-chat'),
    newProjectError: document.getElementById('new-project-error'),
    newProjectSubmit: document.getElementById('new-project-submit'),
    closeNewProjectBtn: document.getElementById('close-new-project-btn'),
    closeNewProjectBtn2: document.getElementById('close-new-project-btn-2'),

    hudWidget: document.getElementById('hud-widget'),
    hudDragHandle: document.getElementById('hud-drag-handle'),
    hudTabQuota: document.getElementById('hud-tab-quota'),
    hudTabStats: document.getElementById('hud-tab-stats'),
    hudDockLeftBtn: document.getElementById('hud-dock-left-btn'),
    hudDockRightBtn: document.getElementById('hud-dock-right-btn'),
    hudMinBtn: document.getElementById('hud-min-btn'),
    hudCloseBtn: document.getElementById('hud-close-btn'),
    hudPaneQuota: document.getElementById('hud-pane-quota'),
    hudPaneStats: document.getElementById('hud-pane-stats'),
    hudQuotaTitle: document.getElementById('hud-quota-title'),
    hudQuotaRefreshBtn: document.getElementById('hud-quota-refresh-btn'),
    hudQuotaContent: document.getElementById('hud-quota-content'),
    hudStatsRefreshBtn: document.getElementById('hud-stats-refresh-btn'),
    hudStatsContent: document.getElementById('hud-stats-content'),
    hudPill: document.getElementById('hud-pill'),
    hudPillText: document.getElementById('hud-pill-text'),
  };

  function showToast(msg, isError = false) {
    if (!msg) return;
    el.toastBar.textContent = msg;
    el.toastBar.classList.toggle('error', Boolean(isError));
    el.toastBar.classList.remove('hidden');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.toastBar.classList.add('hidden');
    }, isError ? 6000 : 3500);
  }

  async function api(path, options = {}) {
    const res = await fetch(`${BASE}${path}`, {
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      ...options,
    });
    let data = {};
    try {
      data = await res.json();
    } catch {
      // ignore empty json
    }
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      showAuthView(data.configured !== false);
      throw new Error(data.error || '登录已过期，请重新登录。');
    }
    if (!res.ok) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  function showAuthView(configured) {
    disconnectWs();
    if (state.hudQuotaTimer) {
      clearInterval(state.hudQuotaTimer);
      state.hudQuotaTimer = null;
    }
    el.hudWidget.classList.add('hidden');
    el.hudPill.classList.add('hidden');
    el.appView.classList.add('hidden');
    el.authView.classList.remove('hidden');
    if (configured) {
      el.authUnconfigured.classList.add('hidden');
      el.authLoginForm.classList.remove('hidden');
      el.authPasswordInput.focus();
    } else {
      el.authLoginForm.classList.add('hidden');
      el.authUnconfigured.classList.remove('hidden');
    }
  }

  async function showAppView() {
    el.authView.classList.add('hidden');
    el.appView.classList.remove('hidden');
    // Guard against browser password-manager autofilling username (e.g. "admin") into the search box
    el.sessionSearchInput.value = '';
    state.sessionSearch = '';
    await Promise.all([loadWorkspaces(), loadSessions()]);
    connectWs();
    initHudWidget();
  }

  function setConnStatus(status, text) {
    el.connDot.classList.remove('online', 'warn');
    if (status === 'online') el.connDot.classList.add('online');
    else if (status === 'warn') el.connDot.classList.add('warn');
    el.connText.textContent = text;
  }

  function connectWs() {
    disconnectWs();
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}${BASE}/ws`;
    setConnStatus('warn', '连接中…');

    const ws = new WebSocket(wsUrl);
    state.ws = ws;

    ws.onopen = () => {
      state.wsRetryMs = 1000;
      setConnStatus('online', '已连接');
      if (!state.sessions.length) {
        loadSessions();
      }
    };

    ws.onmessage = (evt) => {
      let msg;
      try {
        msg = JSON.parse(evt.data);
      } catch {
        return;
      }
      handleWsEvent(msg);
    };

    ws.onclose = () => {
      if (state.ws !== ws) return;
      state.ws = null;
      if (el.appView.classList.contains('hidden')) return;
      setConnStatus('warn', '重连中…');
      const delay = state.wsRetryMs;
      state.wsRetryMs = Math.min(state.wsRetryMs * 1.6, 10000);
      state.wsTimer = setTimeout(connectWs, delay);
    };

    ws.onerror = () => {
      // onclose will handle reconnect
    };
  }

  function disconnectWs() {
    if (state.wsTimer) {
      clearTimeout(state.wsTimer);
      state.wsTimer = null;
    }
    if (state.ws) {
      const old = state.ws;
      state.ws = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }
  }

  function shortPath(p) {
    if (!p) return '';
    const home = state.uiConfig?.homeDir;
    if (home && p.startsWith(home + '/')) {
      return '~/' + p.slice(home.length + 1);
    }
    return p.replace(/^\/home\/[^/]+\//, '~/');
  }

  function applyUiConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    state.uiConfig = { ...state.uiConfig, ...cfg };
    if (el.emptyDefaultCwd && cfg.workspaceRoot) {
      el.emptyDefaultCwd.textContent = cfg.workspaceRoot;
    }
    if (el.uploadsDirLabel && cfg.uploadsDir) {
      el.uploadsDirLabel.textContent = cfg.uploadsDir;
    }
    if (el.exportsDirLabel && cfg.exportsDir) {
      el.exportsDirLabel.textContent = cfg.exportsDir;
    }
    if (el.sysProjectNameLabel && cfg.projectName) {
      el.sysProjectNameLabel.textContent = cfg.projectName;
    }
    if (el.tabGdriveBtn) {
      el.tabGdriveBtn.classList.toggle('hidden', !cfg.hasGdrive);
    }
    if (el.exportsPublicLink) {
      if (cfg.exportsPublicUrl) {
        el.exportsPublicLink.href = cfg.exportsPublicUrl;
        el.exportsPublicLink.classList.remove('hidden');
      } else {
        el.exportsPublicLink.classList.add('hidden');
      }
    }
  }

  function formatRelTime(iso) {
    if (!iso) return '';
    const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (diffSec < 60) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    return `${Math.floor(diffSec / 86400)} 天前`;
  }

  function getVisibleWorkspaces() {
    const sysDir = state.uiConfig?.projectDir || '';
    return (state.workspaces || []).filter((w) => {
      if (!state.showSystemProject && sysDir && w.path === sysDir) {
        return false;
      }
      return true;
    });
  }

  function renderWorkspaceOptions(preferredCwd) {
    const visible = getVisibleWorkspaces();
    const prev = preferredCwd || el.workspaceSelect.value || state.defaultCwd;
    el.workspaceSelect.innerHTML = visible
      .map((w) => `<option value="${window.escapeHtml(w.path)}">${window.escapeHtml(w.label)}</option>`)
      .join('');
    const hasPrev = visible.some((w) => w.path === prev);
    el.workspaceSelect.value = hasPrev ? prev : state.defaultCwd;
  }

  async function loadWorkspaces(preferredCwd) {
    try {
      const data = await api('/api/workspaces');
      state.workspaces = data.workspaces || [];
      state.defaultCwd = data.defaultCwd || state.defaultCwd;
      if (data.uiConfig) applyUiConfig(data.uiConfig);
      renderWorkspaceOptions(preferredCwd);
      renderSessionsList();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function loadSessions() {
    if (!state.sessions.length) {
      el.sessionsList.innerHTML = '<div class="muted" style="padding:14px 12px;text-align:center;font-size:13px;">正在加载历史对话…</div>';
    }
    try {
      const data = await api('/api/sessions');
      state.sessions = data.sessions || [];
      renderSessionsList();
    } catch (err) {
      el.sessionsList.innerHTML = `
        <div style="padding:14px 12px;text-align:center;font-size:13px;">
          <div class="error-text" style="margin:0 0 8px;">加载失败：${window.escapeHtml(err.message)}</div>
          <button type="button" class="btn btn-ghost btn-sm" id="retry-sessions-btn">重试</button>
        </div>
      `;
      const retryBtn = document.getElementById('retry-sessions-btn');
      if (retryBtn) retryBtn.addEventListener('click', loadSessions);
      showToast(err.message, true);
    }
  }

  function getSessionDisplayTitle(s) {
    return (s && (s.customTitle || s.title)) || '未命名对话';
  }

  function renderSessionItemHtml(s, showCwdBadge = false) {
    const active = s.sessionId === state.currentSessionId ? 'active' : '';
    const title = getSessionDisplayTitle(s);
    const runningDot = s.running ? '<span class="session-running-dot" title="执行中"></span>' : '';
    const pinIcon = s.pinned ? '<span class="pin-icon" title="已置顶">📌</span>' : '';
    const pinText = s.pinned ? '取消置顶' : '置顶';
    const metaLeft = showCwdBadge
      ? `<span class="cwd-badge">${window.escapeHtml(shortPath(s.cwd))}</span>`
      : '<span></span>';
    return `
      <div class="session-item ${active}" data-session-id="${window.escapeHtml(s.sessionId)}" data-cwd="${window.escapeHtml(s.cwd || '')}">
        <div class="session-item-top">
          ${runningDot}
          ${pinIcon}
          <span class="session-item-title" title="${window.escapeHtml(title)}">${window.escapeHtml(title)}</span>
        </div>
        <div class="session-item-meta">
          ${metaLeft}
          <span>${window.escapeHtml(formatRelTime(s.updatedAt))}</span>
        </div>
        <div class="session-item-actions">
          <button type="button" class="session-act-btn" data-sess-pin="${window.escapeHtml(s.sessionId)}">${pinText}</button>
          <button type="button" class="session-act-btn" data-sess-rename="${window.escapeHtml(s.sessionId)}">改名</button>
          <button type="button" class="session-act-btn danger" data-sess-del="${window.escapeHtml(s.sessionId)}">删除</button>
        </div>
      </div>
    `;
  }

  function buildProjectGroups() {
    const projectWorkspaces = getVisibleWorkspaces().filter((w) => w.group === 'project');
    const groups = [];
    const byKey = new Map();

    // 1. Project folders under workspace root
    for (const pw of projectWorkspaces) {
      const displayName = pw.path.split('/').pop() || pw.label;
      const g = {
        key: pw.path,
        name: displayName,
        path: pw.path,
        kind: 'project',
        canCreateChat: true,
        sessions: [],
      };
      groups.push(g);
      byKey.set(g.key, g);
    }

    // 2. Core workspace root
    const rootGroup = {
      key: state.defaultCwd,
      name: '公共工作区 (workspace)',
      path: state.defaultCwd,
      kind: 'core',
      canCreateChat: true,
      sessions: [],
    };
    byKey.set(rootGroup.key, rootGroup);

    // 3. Other directories (home, uploads, exports, etc.)
    const otherGroup = {
      key: '__other__',
      name: '其他目录',
      path: '',
      kind: 'other',
      canCreateChat: false,
      sessions: [],
    };

    // Assign each session to its best-matching project group
    const sortedProjectPaths = projectWorkspaces
      .map((w) => w.path)
      .sort((a, b) => b.length - a.length);

    for (const s of state.sessions) {
      const scwd = (s.cwd || '').replace(/\/+$/, '');
      const matchedPath = sortedProjectPaths.find(
        (p) => scwd === p || scwd.startsWith(p + '/')
      );
      if (matchedPath && byKey.has(matchedPath)) {
        byKey.get(matchedPath).sessions.push(s);
      } else if (scwd === state.defaultCwd) {
        rootGroup.sessions.push(s);
      } else {
        otherGroup.sessions.push(s);
      }
    }

    // Sort project groups: newly created project first, then by latest activity / pinned, then name
    const latestTime = (g) => {
      let max = '';
      for (const s of g.sessions) {
        if ((s.updatedAt || '') > max) max = s.updatedAt || '';
      }
      return max;
    };
    groups.sort((a, b) => {
      if (a.path === state.recentProjectPath) return -1;
      if (b.path === state.recentProjectPath) return 1;
      const ta = latestTime(a);
      const tb = latestTime(b);
      if (ta !== tb) return tb.localeCompare(ta);
      return a.name.localeCompare(b.name, 'zh-CN');
    });

    const result = [...groups, rootGroup];
    if (otherGroup.sessions.length > 0) {
      result.push(otherGroup);
    }
    return result;
  }

  function renderSessionsList() {
    const q = (state.sessionSearch || '').trim().toLowerCase();
    const groups = buildProjectGroups();

    const htmlParts = [];
    for (const g of groups) {
      const groupMatchesQuery = q && `${g.name} ${g.path}`.toLowerCase().includes(q);
      const filteredSessions = q
        ? groupMatchesQuery
          ? g.sessions
          : g.sessions.filter((s) =>
              `${s.customTitle || ''} ${s.title || ''} ${s.cwd || ''}`.toLowerCase().includes(q)
            )
        : g.sessions;

      if (q && !groupMatchesQuery && filteredSessions.length === 0) {
        continue;
      }

      const isCollapsed = !q && state.collapsedProjects.has(g.key);
      const chevron = isCollapsed ? '▸' : '▾';
      const icon = g.kind === 'project' ? '📁' : g.kind === 'core' ? '🗂️' : '📂';
      const addBtn = g.canCreateChat
        ? `<button type="button" class="project-add-btn" data-project-new-chat="${window.escapeHtml(g.path)}" title="在「${window.escapeHtml(g.name)}」下新建对话">＋</button>`
        : '';
      const sysDir = state.uiConfig?.projectDir || '';
      const delBtn = g.kind === 'project' && g.path !== sysDir && g.name !== (state.uiConfig?.projectName || 'WebOS')
        ? `<button type="button" class="project-del-btn" data-project-del-name="${window.escapeHtml(g.name)}" title="删除项目文件夹「${window.escapeHtml(g.name)}」">×</button>`
        : '';
      const headerActions = (addBtn || delBtn)
        ? `<div class="project-header-actions">${addBtn}${delBtn}</div>`
        : '';

      const bodyHtml = isCollapsed
        ? ''
        : filteredSessions.length
          ? `<div class="project-group-body">${filteredSessions
              .map((s) => renderSessionItemHtml(s, g.kind === 'other'))
              .join('')}</div>`
          : `<div class="project-group-body"><div class="project-empty-hint">暂无对话，点右侧 ＋ 新建</div></div>`;

      htmlParts.push(`
        <div class="project-group" data-project-key="${window.escapeHtml(g.key)}">
          <div class="project-group-header">
            <button type="button" class="project-toggle-btn" data-project-toggle="${window.escapeHtml(g.key)}">
              <span class="project-chevron">${chevron}</span>
              <span>${icon}</span>
              <span class="project-name-text" title="${window.escapeHtml(g.path || g.name)}">${window.escapeHtml(g.name)}</span>
              <span class="project-count">${filteredSessions.length}</span>
            </button>
            ${headerActions}
          </div>
          ${bodyHtml}
        </div>
      `);
    }

    if (!htmlParts.length) {
      const msg = q ? '没有匹配的项目或对话' : '暂无项目与对话';
      el.sessionsList.innerHTML = `<div class="muted" style="padding:12px;text-align:center;font-size:13px;">${msg}</div>`;
      return;
    }

    el.sessionsList.innerHTML = htmlParts.join('');
  }

  async function selectSession(sessionId, cwd) {
    closeMobileSidebar();
    state.currentSessionId = sessionId;
    state.currentSession = null;
    renderSessionsList();
    el.emptyState.classList.add('hidden');
    el.messagesList.innerHTML = '<div class="muted" style="padding:20px;text-align:center;">正在加载对话记录…</div>';
    el.permissionArea.classList.add('hidden');
    el.promptInput.disabled = true;
    el.chatUploadBtn.disabled = true;
    el.sendBtn.disabled = true;
    el.promptInput.placeholder = '正在进入对话，请稍候…';

    try {
      const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : '';
      const data = await api(`/api/sessions/${encodeURIComponent(sessionId)}${query}`);
      if (state.currentSessionId !== sessionId) return;
      state.currentSession = data.session;
      renderCurrentSession(true);
      el.promptInput.focus();
    } catch (err) {
      if (state.currentSessionId !== sessionId) return;
      el.messagesList.innerHTML = `<div class="error-text" style="text-align:center;padding:20px;">${window.escapeHtml(err.message)}</div>`;
      showToast(err.message, true);
    }
  }

  async function createNewSession(targetCwd) {
    closeMobileSidebar();
    const cwd = (typeof targetCwd === 'string' && targetCwd) ? targetCwd : (el.workspaceSelect.value || state.defaultCwd);
    // Keep dropdown synced with the project where the user created the chat
    if (state.workspaces.some((w) => w.path === cwd)) {
      el.workspaceSelect.value = cwd;
    }
    // Expand the target group if it was collapsed
    if (state.collapsedProjects.has(cwd)) {
      state.collapsedProjects.delete(cwd);
      saveCollapsedProjects(state.collapsedProjects);
    }

    el.newSessionBtn.disabled = true;
    try {
      const data = await api('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ cwd }),
      });
      state.currentSession = data.session;
      state.currentSessionId = data.session.sessionId;
      state.sessions.unshift({
        sessionId: data.session.sessionId,
        cwd: data.session.cwd,
        title: data.session.title || '新对话',
        updatedAt: new Date().toISOString(),
        running: false,
        pendingCount: 0,
      });
      renderSessionsList();
      renderCurrentSession(true);
      el.promptInput.focus();
    } catch (err) {
      showToast(err.message, true);
    } finally {
      el.newSessionBtn.disabled = false;
    }
  }

  function openNewProjectModal() {
    el.newProjectNameInput.value = '';
    const wsRoot = state.uiConfig?.workspaceRoot || state.defaultCwd || '~/workspace';
    el.newProjectPathPreview.textContent = `${wsRoot}/…`;
    el.newProjectError.classList.add('hidden');
    el.newProjectError.textContent = '';
    el.newProjectModal.classList.remove('hidden');
    setTimeout(() => el.newProjectNameInput.focus(), 30);
  }

  function closeNewProjectModal() {
    el.newProjectModal.classList.add('hidden');
  }

  function renderCurrentSession(forceScroll = false) {
    const s = state.currentSession;
    if (!s) {
      el.controlsBar.classList.add('hidden');
      el.emptyState.classList.remove('hidden');
      el.messagesList.innerHTML = '';
      el.permissionArea.classList.add('hidden');
      el.currentTitle.textContent = '未选择对话';
      el.currentCwd.textContent = '—';
      el.promptInput.disabled = true;
      el.promptInput.placeholder = '请先选择或新建一个对话…';
      el.chatUploadBtn.disabled = true;
      el.sendBtn.disabled = true;
      el.stopBtn.classList.add('hidden');
      el.sendBtn.classList.remove('hidden');
      return;
    }

    el.emptyState.classList.add('hidden');
    el.controlsBar.classList.remove('hidden');
    el.currentTitle.textContent = s.customTitle || s.title || '新对话';
    el.currentCwd.textContent = shortPath(s.cwd);
    el.autoApproveToggle.checked = Boolean(s.autoApprove);

    renderControls(s);
    renderMessages(s.messages || [], forceScroll);
    renderPermissions(s.pendingPermissions || []);
    updateComposerState(s.running);
    renderHudStats();
    updateHudPillText();
  }

  function renderControls(s) {
    const opts = Array.isArray(s.configOptions) ? s.configOptions : [];
    const modelOpt = opts.find((o) => o.id === 'model');
    const thoughtOpt = opts.find((o) => o.id === 'thought_level');
    const modeOpt = opts.find((o) => o.id === 'mode');

    if (modelOpt && Array.isArray(modelOpt.options)) {
      el.modelSelect.innerHTML = modelOpt.options
        .map((o) => `<option value="${window.escapeHtml(o.value)}">${window.escapeHtml(o.name)}</option>`)
        .join('');
      el.modelSelect.value = modelOpt.currentValue || '';
    } else if (s.models?.availableModels) {
      el.modelSelect.innerHTML = s.models.availableModels
        .map((m) => `<option value="${window.escapeHtml(m.modelId)}">${window.escapeHtml(m.name)}</option>`)
        .join('');
      el.modelSelect.value = s.models.currentModelId || '';
    }
    const curModelVal = String(el.modelSelect.value || '').toLowerCase();
    el.topbarOrchBtn.classList.toggle('hidden', !curModelVal.includes('orchestrator'));

    if (thoughtOpt && Array.isArray(thoughtOpt.options) && thoughtOpt.options.length > 0) {
      el.thoughtControl.classList.remove('hidden');
      el.thoughtSelect.innerHTML = thoughtOpt.options
        .map((o) => `<option value="${window.escapeHtml(o.value)}">${window.escapeHtml(THOUGHT_LABELS[o.value] || o.name)}</option>`)
        .join('');
      el.thoughtSelect.value = thoughtOpt.currentValue || '';
    } else {
      el.thoughtControl.classList.add('hidden');
    }

    if (modeOpt && Array.isArray(modeOpt.options)) {
      el.modeSelect.innerHTML = modeOpt.options
        .map((o) => `<option value="${window.escapeHtml(o.value)}">${window.escapeHtml(MODE_LABELS[o.value] || o.name)}</option>`)
        .join('');
      el.modeSelect.value = modeOpt.currentValue || 'default';
    } else if (s.modes?.availableModes) {
      el.modeSelect.innerHTML = s.modes.availableModes
        .map((m) => `<option value="${window.escapeHtml(m.id)}">${window.escapeHtml(MODE_LABELS[m.id] || m.name)}</option>`)
        .join('');
      el.modeSelect.value = s.modes.currentModeId || 'default';
    }
  }

  function updateComposerState(running) {
    const isMobile = window.innerWidth <= 680;
    el.promptInput.disabled = !state.currentSession;
    el.chatUploadBtn.disabled = !state.currentSession;
    el.promptInput.placeholder = state.currentSession
      ? running
        ? (isMobile ? 'AI 回复中，可点停止…' : 'AI 正在回复中，你可以点击右侧“停止”随时中断…')
        : (isMobile ? '输入消息…' : '输入你的需求，按 Enter 发送，Shift + Enter 换行…')
      : (isMobile ? '请先选择或新建对话…' : '请先选择或新建一个对话…');

    if (!el.promptInput.value) {
      el.promptInput.style.height = '';
    }

    if (running) {
      el.sendBtn.classList.add('hidden');
      el.stopBtn.classList.remove('hidden');
      el.stopBtn.disabled = false;
    } else {
      el.stopBtn.classList.add('hidden');
      el.sendBtn.classList.remove('hidden');
      el.sendBtn.disabled = !state.currentSession;
    }
  }

  function isNearBottom() {
    const a = el.messagesArea;
    return a.scrollHeight - a.scrollTop - a.clientHeight < 120;
  }

  function scrollToBottom() {
    el.messagesArea.scrollTop = el.messagesArea.scrollHeight;
  }

  function formatToolValue(val) {
    if (val == null) return '';
    if (typeof val === 'string') return val.length > 2000 ? val.slice(0, 2000) + '\n…（内容较长已截断）' : val;
    try {
      const s = JSON.stringify(val, null, 2);
      return s.length > 2000 ? s.slice(0, 2000) + '\n…（内容较长已截断）' : s;
    } catch {
      return String(val);
    }
  }

  function isImagePath(p) {
    return /\.(png|jpe?g|gif|webp|bmp)$/i.test(String(p || '').trim());
  }

  function resolvePreviewUrlForPath(agentPath) {
    const p = String(agentPath || '').trim();
    if (!p) return '';
    const cfg = state.uiConfig || {};

    if (cfg.uploadsDir && p.startsWith(cfg.uploadsDir + '/')) {
      const rest = p.slice(cfg.uploadsDir.length + 1);
      if (rest && !rest.includes('/')) {
        return `${BASE}/api/uploads/raw/${encodeURIComponent(rest)}`;
      }
    }
    const uploadsMatch = p.match(/^\/home\/[^/]+\/uploads\/([^/]+)$/);
    if (uploadsMatch) {
      return `${BASE}/api/uploads/raw/${encodeURIComponent(uploadsMatch[1])}`;
    }

    if (cfg.exportsDir && p.startsWith(cfg.exportsDir + '/')) {
      const rest = p.slice(cfg.exportsDir.length + 1);
      if (rest && !rest.includes('/')) {
        return `${BASE}/api/exports/download/${encodeURIComponent(rest)}?inline=1`;
      }
    }
    if (cfg.hasGdrive && cfg.gdriveDir && p.startsWith(cfg.gdriveDir + '/')) {
      const sub = p.slice(cfg.gdriveDir.length + 1);
      if (sub) {
        return `${BASE}/api/browse/preview?root=gdrive&sub=${encodeURIComponent(sub)}`;
      }
    }
    if (cfg.workspaceRoot && p.startsWith(cfg.workspaceRoot + '/')) {
      const sub = p.slice(cfg.workspaceRoot.length + 1);
      if (sub) {
        return `${BASE}/api/browse/preview?root=workspace&sub=${encodeURIComponent(sub)}`;
      }
    }
    return '';
  }

  function renderComposerAttachments() {
    const list = state.pendingAttachments || [];
    if (!list.length) {
      el.composerAttachments.innerHTML = '';
      el.composerAttachments.classList.add('hidden');
      return;
    }

    el.composerAttachments.classList.remove('hidden');
    el.composerAttachments.innerHTML = list
      .map((att) => {
        if (att.isImage && att.previewUrl) {
          return `
            <div class="att-img-card" title="${window.escapeHtml(att.name)}">
              <img
                class="att-img-thumb"
                src="${window.escapeHtml(att.previewUrl)}"
                alt="${window.escapeHtml(att.name)}"
                data-att-preview-url="${window.escapeHtml(att.previewUrl)}"
                data-att-preview-name="${window.escapeHtml(att.name)}"
              />
              <button type="button" class="att-remove-btn" data-att-remove="${window.escapeHtml(att.id)}" title="移除附件">×</button>
            </div>
          `;
        }
        const icon = att.isDir ? '📁' : '📄';
        return `
          <div class="att-file-chip" title="${window.escapeHtml(att.agentPath)}">
            <span>${icon}</span>
            <span class="att-file-name">${window.escapeHtml(att.name)}</span>
            <button type="button" class="att-remove-btn" data-att-remove="${window.escapeHtml(att.id)}" title="移除附件">×</button>
          </div>
        `;
      })
      .join('');
  }

  function addPendingAttachment(agentPath, opts = {}) {
    const cleanPath = String(agentPath || '').trim();
    if (!cleanPath) return;
    if (!state.currentSession) {
      navigator.clipboard?.writeText(cleanPath).catch(() => {});
      showToast(`已复制路径（请先选择或新建对话后再添加）：${cleanPath}`);
      return;
    }
    if (state.pendingAttachments.some((a) => a.agentPath === cleanPath)) {
      el.promptInput.focus();
      return;
    }
    const name = opts.name || cleanPath.split('/').pop() || cleanPath;
    const isImage = opts.isImage !== undefined ? Boolean(opts.isImage) : isImagePath(cleanPath);
    const previewUrl = opts.previewUrl || (isImage ? resolvePreviewUrlForPath(cleanPath) : '');
    state.pendingAttachments.push({
      id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      agentPath: cleanPath,
      name,
      isImage,
      isDir: Boolean(opts.isDir),
      previewUrl,
    });
    renderComposerAttachments();
    el.promptInput.focus();
  }

  function renderUserBubbleHtml(rawText) {
    const lines = String(rawText || '').split(/\r?\n/);
    const images = [];
    const textLines = [];

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.includes(' ') && isImagePath(trimmed)) {
        const previewUrl = resolvePreviewUrlForPath(trimmed);
        if (previewUrl) {
          images.push({
            url: previewUrl,
            name: trimmed.split('/').pop() || trimmed,
            path: trimmed,
          });
          continue;
        }
      }
      textLines.push(line);
    }

    const imgGridHtml = images.length
      ? `<div class="msg-img-grid">${images
          .map(
            (img) => `
              <img
                class="msg-img-thumb"
                src="${window.escapeHtml(img.url)}"
                alt="${window.escapeHtml(img.name)}"
                title="点击查看大图：${window.escapeHtml(img.name)}"
                loading="lazy"
                data-msg-img-url="${window.escapeHtml(img.url)}"
                data-msg-img-name="${window.escapeHtml(img.name)}"
                onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'msg-img-fallback',textContent:'🖼️ '+this.alt}))"
              />
            `
          )
          .join('')}</div>`
      : '';

    const cleanText = textLines.join('\n').trim();
    const textHtml = cleanText ? `<div class="msg-user-text">${window.escapeHtml(cleanText)}</div>` : '';
    return `${imgGridHtml}${textHtml || (!imgGridHtml ? window.escapeHtml(rawText || '') : '')}`;
  }

  function renderMessages(messages, forceScroll = false) {
    const shouldScroll = forceScroll || isNearBottom();
    if (!messages.length) {
      el.messagesList.innerHTML = '<div class="muted" style="text-align:center;padding:30px;">这是一个新对话，在下方输入内容开始吧。</div>';
      return;
    }

    const html = messages
      .map((m) => {
        if (m.role === 'user') {
          return `<div class="msg-row user"><div class="msg-bubble-user">${renderUserBubbleHtml(m.text || '')}</div></div>`;
        }
        const partsHtml = (m.parts || [])
          .map((p) => {
            if (p.type === 'thought') {
              return `
                <details class="thought-block">
                  <summary>思考过程</summary>
                  <div class="thought-content">${window.escapeHtml(p.text || '')}</div>
                </details>
              `;
            }
            if (p.type === 'tool') {
              const statusKey = p.status || 'in_progress';
              const statusLabel = TOOL_STATUS_LABELS[statusKey] || statusKey;
              const inText = formatToolValue(p.rawInput);
              const outText = formatToolValue(p.rawOutput);
              return `
                <details class="tool-card">
                  <summary>
                    <span class="tool-title">🔧 ${window.escapeHtml(p.title || p.name || '工具调用')}</span>
                    <span class="tool-status ${window.escapeHtml(statusKey)}">${window.escapeHtml(statusLabel)}</span>
                  </summary>
                  <div class="tool-detail">
                    ${inText ? `<div class="muted">输入参数：</div><pre>${window.escapeHtml(inText)}</pre>` : ''}
                    ${outText ? `<div class="muted">返回结果：</div><pre>${window.escapeHtml(outText)}</pre>` : ''}
                  </div>
                </details>
              `;
            }
            if (p.type === 'plan') {
              const items = (p.entries || [])
                .map((e) => `<li>${window.escapeHtml(e.content || e.title || JSON.stringify(e))}</li>`)
                .join('');
              return `<div class="plan-box"><strong>执行计划</strong><ul>${items}</ul></div>`;
            }
            if (p.type === 'text') {
              return `<div class="md-body">${window.renderMarkdown(p.text || '')}</div>`;
            }
            return '';
          })
          .join('');
        return `<div class="msg-row assistant"><div class="msg-card-assistant">${partsHtml || '<span class="muted">正在思考…</span>'}</div></div>`;
      })
      .join('');

    el.messagesList.innerHTML = html;
    if (shouldScroll) scrollToBottom();
  }

  function renderPermissions(list) {
    if (!list || !list.length) {
      el.permissionArea.innerHTML = '';
      el.permissionArea.classList.add('hidden');
      return;
    }

    el.permissionArea.classList.remove('hidden');
    el.permissionArea.innerHTML = list
      .map((req) => {
        const tc = req.toolCall || {};
        const rawTitle = String(tc.title || tc.name || '执行操作').trim();
        const firstLine = rawTitle.split(/\r?\n/)[0] || '执行操作';
        const shortTitle = firstLine.length > 80 ? `${firstLine.slice(0, 80)}…` : firstLine;
        const hasLongTitle = rawTitle.length > 80 || rawTitle.includes('\n');
        const inputVal = tc.rawInput ?? tc.args ?? null;
        const formattedInput = formatToolValue(inputVal);
        const detail = formattedInput || (hasLongTitle ? formatToolValue(rawTitle) : '');
        const btns = (req.options || [])
          .map((opt) => {
            const label = PERM_LABELS[opt.kind] || opt.name || opt.kind;
            const isAllow = String(opt.kind || '').includes('allow');
            const cls = isAllow ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm btn-danger-text';
            return `<button type="button" class="${cls}" data-perm-req="${window.escapeHtml(req.requestId)}" data-perm-opt="${window.escapeHtml(opt.optionId)}">${window.escapeHtml(label)}</button>`;
          })
          .join('');
        return `
          <div class="permission-card">
            <div class="permission-title" title="${window.escapeHtml(shortTitle)}">AI 请求执行操作，请确认：${window.escapeHtml(shortTitle)}</div>
            ${detail ? `<pre class="permission-detail">${window.escapeHtml(detail)}</pre>` : ''}
            <div class="permission-actions">
              ${btns}
              <button type="button" class="btn btn-ghost btn-sm" data-perm-req="${window.escapeHtml(req.requestId)}" data-perm-cancel="1">取消</button>
            </div>
          </div>
        `;
      })
      .join('');
    scrollToBottom();
  }

  function applyLiveUpdateToCurrentSession(update) {
    const s = state.currentSession;
    if (!s) return;
    if (!Array.isArray(s.messages)) s.messages = [];

    const ensureAssistant = () => {
      const last = s.messages[s.messages.length - 1];
      if (last && last.role === 'assistant') return last;
      const msg = { id: `asst_${Date.now()}`, role: 'assistant', parts: [], ts: new Date().toISOString() };
      s.messages.push(msg);
      return msg;
    };

    const appendText = (partType, content) => {
      const text = typeof content === 'string' ? content : content?.text || '';
      if (!text) return;
      const msg = ensureAssistant();
      const lastPart = msg.parts[msg.parts.length - 1];
      if (lastPart && lastPart.type === partType) {
        lastPart.text += text;
      } else {
        msg.parts.push({ type: partType, text });
      }
    };

    switch (update.sessionUpdate) {
      case 'agent_thought_chunk':
        appendText('thought', update.content);
        renderMessages(s.messages, false);
        break;
      case 'agent_message_chunk':
        appendText('text', update.content);
        renderMessages(s.messages, false);
        break;
      case 'tool_call':
      case 'tool_call_update': {
        const msg = ensureAssistant();
        const tid = update.toolCallId || `tool_${Date.now()}`;
        let part = null;
        for (let i = msg.parts.length - 1; i >= 0; i--) {
          if (msg.parts[i].type === 'tool' && msg.parts[i].toolCallId === tid) {
            part = msg.parts[i];
            break;
          }
        }
        if (!part) {
          part = {
            type: 'tool',
            toolCallId: tid,
            name: update.name || '',
            title: update.title || update.name || '工具调用',
            kind: update.kind || '',
            status: update.status || 'in_progress',
            rawInput: update.rawInput ?? update.args ?? null,
            rawOutput: update.rawOutput ?? null,
          };
          msg.parts.push(part);
        } else {
          if (update.name !== undefined) part.name = update.name;
          if (update.title !== undefined) part.title = update.title;
          if (update.kind !== undefined) part.kind = update.kind;
          if (update.status !== undefined) part.status = update.status;
          if (update.rawInput !== undefined) part.rawInput = update.rawInput;
          if (update.rawOutput !== undefined) part.rawOutput = update.rawOutput;
          else if (update.content !== undefined && part.rawOutput == null) part.rawOutput = update.content;
        }
        renderMessages(s.messages, false);
        break;
      }
      case 'plan': {
        const msg = ensureAssistant();
        const idx = msg.parts.findIndex((p) => p.type === 'plan');
        const planPart = { type: 'plan', entries: update.entries || [] };
        if (idx >= 0) msg.parts[idx] = planPart;
        else msg.parts.push(planPart);
        renderMessages(s.messages, false);
        break;
      }
      case 'config_option_update':
        if (Array.isArray(update.configOptions)) {
          s.configOptions = update.configOptions;
          renderControls(s);
        }
        break;
      case 'current_mode_update':
        if (update.currentModeId) {
          if (s.modes) s.modes.currentModeId = update.currentModeId;
          const modeOpt = (s.configOptions || []).find((o) => o.id === 'mode');
          if (modeOpt) modeOpt.currentValue = update.currentModeId;
          renderControls(s);
        }
        break;
      case 'session_info_update':
        if (update.title) {
          s.title = update.title;
          el.currentTitle.textContent = s.title;
          const listItem = state.sessions.find((x) => x.sessionId === s.sessionId);
          if (listItem) listItem.title = update.title;
          renderSessionsList();
        }
        break;
      default:
        break;
    }
  }

  function handleWsEvent(evt) {
    if (evt.type === 'acp_status') {
      if (evt.status === 'connected') setConnStatus('online', '已连接');
      else if (evt.status === 'restarting') {
        setConnStatus('warn', '引擎重启中…');
        showToast(evt.message || '后台 AI 引擎正在重启…', false);
      } else if (evt.status === 'error') {
        setConnStatus('warn', '异常');
        showToast(evt.message || '连接异常', true);
      }
      return;
    }

    if (evt.type === 'session_state') {
      const listItem = state.sessions.find((x) => x.sessionId === evt.sessionId);
      if (listItem) {
        listItem.running = Boolean(evt.running);
        renderSessionsList();
      }
      if (evt.sessionId === state.currentSessionId && state.currentSession) {
        state.currentSession.running = Boolean(evt.running);
        state.currentSession.autoApprove = Boolean(evt.autoApprove);
        el.autoApproveToggle.checked = state.currentSession.autoApprove;
        updateComposerState(state.currentSession.running);
      }
      return;
    }

    if (evt.type === 'session_config' && evt.sessionId === state.currentSessionId && state.currentSession) {
      if (evt.configOptions) state.currentSession.configOptions = evt.configOptions;
      if (evt.models) state.currentSession.models = evt.models;
      if (evt.modes) state.currentSession.modes = evt.modes;
      renderControls(state.currentSession);
      return;
    }

    if (evt.type === 'session_update' && evt.sessionId === state.currentSessionId) {
      applyLiveUpdateToCurrentSession(evt.update || {});
      return;
    }

    if (evt.type === 'permission_request' && evt.sessionId === state.currentSessionId && state.currentSession) {
      if (!Array.isArray(state.currentSession.pendingPermissions)) {
        state.currentSession.pendingPermissions = [];
      }
      state.currentSession.pendingPermissions.push({
        requestId: evt.requestId,
        toolCall: evt.toolCall,
        options: evt.options,
        createdAt: evt.createdAt,
      });
      renderPermissions(state.currentSession.pendingPermissions);
      return;
    }

    if (evt.type === 'permission_resolved' && evt.sessionId === state.currentSessionId && state.currentSession) {
      state.currentSession.pendingPermissions = (state.currentSession.pendingPermissions || []).filter(
        (p) => p.requestId !== evt.requestId
      );
      renderPermissions(state.currentSession.pendingPermissions);
      return;
    }

    if (evt.type === 'permission_auto_approved' && evt.sessionId === state.currentSessionId) {
      const title = evt.toolCall?.title || evt.toolCall?.name || '操作';
      showToast(`已自动允许：${title}`);
      return;
    }

    if (evt.type === 'session_stats' && evt.sessionId === state.currentSessionId && state.currentSession) {
      state.currentSession.stats = evt.stats;
      renderHudStats();
      updateHudPillText();
      return;
    }

    if (evt.type === 'turn_complete' && evt.sessionId === state.currentSessionId) {
      if (evt.error) {
        showToast(`执行出错：${evt.error}`, true);
      }
      loadSessions();
      refreshHudQuota(false);
    }
  }

  async function sendPrompt() {
    if (!state.currentSession || state.currentSession.running) return;
    const rawInputText = el.promptInput.value.trim();
    const attachments = [...(state.pendingAttachments || [])];
    if (!rawInputText && !attachments.length) return;

    const attachmentLines = attachments.map((a) => a.agentPath).join('\n');
    const text = attachmentLines && rawInputText
      ? `${attachmentLines}\n${rawInputText}`
      : attachmentLines || rawInputText;

    el.promptInput.value = '';
    autoResizeTextarea();
    state.pendingAttachments = [];
    renderComposerAttachments();

    // Optimistic user message display
    if (!Array.isArray(state.currentSession.messages)) state.currentSession.messages = [];
    const optimisticMsg = {
      id: `user_${Date.now()}`,
      role: 'user',
      text,
      ts: new Date().toISOString(),
    };
    state.currentSession.messages.push(optimisticMsg);
    state.currentSession.running = true;
    renderMessages(state.currentSession.messages, true);
    updateComposerState(true);

    try {
      await api(`/api/sessions/${encodeURIComponent(state.currentSessionId)}/prompt`, {
        method: 'POST',
        body: JSON.stringify({ text, cwd: state.currentSession.cwd || '' }),
      });
    } catch (err) {
      // Roll back optimistic message and restore composer text + attachments so nothing is lost
      state.currentSession.messages = state.currentSession.messages.filter((m) => m.id !== optimisticMsg.id);
      state.currentSession.running = false;
      renderMessages(state.currentSession.messages, false);
      updateComposerState(false);
      el.promptInput.value = rawInputText;
      autoResizeTextarea();
      state.pendingAttachments = attachments;
      renderComposerAttachments();
      showToast(err.message, true);
    }
  }

  async function stopTurn() {
    if (!state.currentSessionId) return;
    el.stopBtn.disabled = true;
    try {
      await api(`/api/sessions/${encodeURIComponent(state.currentSessionId)}/cancel`, {
        method: 'POST',
        body: '{}',
      });
      showToast('已发送停止指令');
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function changeConfig(configId, value) {
    if (!state.currentSessionId) return;
    try {
      const data = await api(`/api/sessions/${encodeURIComponent(state.currentSessionId)}/config`, {
        method: 'POST',
        body: JSON.stringify({ configId, value, cwd: state.currentSession?.cwd || '' }),
      });
      if (state.currentSession) {
        if (data.configOptions) state.currentSession.configOptions = data.configOptions;
        if (data.models) state.currentSession.models = data.models;
        if (data.modes) state.currentSession.modes = data.modes;
        renderControls(state.currentSession);
      }
    } catch (err) {
      showToast(err.message, true);
      if (state.currentSession) renderControls(state.currentSession);
    }
  }

  async function openUsageModal(forceRefresh = false) {
    el.usageModal.classList.remove('hidden');
    el.usageBody.innerHTML = '<div class="muted">正在查询账号剩余额度…</div>';
    try {
      const data = await api(`/api/usage${forceRefresh ? '?refresh=1' : ''}`);
      if (data.modelProvider === 'gemini') {
        el.usageBody.innerHTML = `
          <div class="notice notice-warn">
            <strong>当前为 Google AI Studio API 密钥模式</strong>
            <p>${window.escapeHtml(data.raw || '当前按 API 用量计费，不消耗 Google 账号 5h/周套餐额度。')}</p>
          </div>
        `;
        return;
      }
      const rows = data.rows || [];
      if (!rows.length) {
        el.usageBody.innerHTML = `<pre class="cmd-box">${window.escapeHtml(data.raw || '暂无额度信息')}</pre>`;
        return;
      }
      el.usageBody.innerHTML = rows
        .map((r) => {
          if (r.remainingPercent === null || Number.isNaN(r.remainingPercent)) {
            return `<div class="usage-row"><div class="muted">${window.escapeHtml(r.raw)}</div></div>`;
          }
          const pct = Math.max(0, Math.min(100, r.remainingPercent));
          const cls = pct < 20 ? 'low' : pct < 50 ? 'mid' : '';
          return `
            <div class="usage-row">
              <div class="usage-row-top">
                <span class="usage-group">${window.escapeHtml(r.group)} · ${window.escapeHtml(r.metric)}</span>
                <strong>${window.escapeHtml(r.remaining)}</strong>
              </div>
              <div class="progress-track"><div class="progress-fill ${cls}" style="width:${pct}%"></div></div>
              ${r.resetAt ? `<div class="usage-meta">重置时间：${window.escapeHtml(r.resetAt)}</div>` : ''}
            </div>
          `;
        })
        .join('');
    } catch (err) {
      el.usageBody.innerHTML = `<div class="error-text">${window.escapeHtml(err.message)}</div>`;
    }
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  async function uploadSingleFile(file) {
    const res = await fetch(`${BASE}/api/uploads`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'X-Filename': encodeURIComponent(file.name || 'file.bin'),
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: file,
    });
    let data = {};
    try {
      data = await res.json();
    } catch {
      // ignore
    }
    if (res.status === 401) {
      showAuthView(data.configured !== false);
      throw new Error(data.error || '登录已过期，请重新登录。');
    }
    if (!res.ok) {
      throw new Error(data.error || `上传失败 (${res.status})`);
    }
    return data;
  }

  function insertPathToComposer(agentPath, opts = {}) {
    addPendingAttachment(agentPath, opts);
  }

  async function handleChatFilesUpload(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    el.chatUploadBtn.disabled = true;
    const oldLabel = el.chatUploadBtn.textContent;
    const uploadedPaths = [];
    try {
      for (let i = 0; i < files.length; i++) {
        el.chatUploadBtn.textContent = `上传中 ${i + 1}/${files.length}`;
        const f = files[i];
        const res = await uploadSingleFile(f);
        const uploadsRoot = state.uiConfig?.uploadsDir || '~/uploads';
        const agentPath = res.agent_path || (res.name ? `${uploadsRoot}/${res.name}` : '');
        if (agentPath) {
          const isImg = Boolean(f.type?.startsWith('image/')) || isImagePath(agentPath);
          const previewUrl = res.name ? `${BASE}/api/uploads/raw/${encodeURIComponent(res.name)}` : '';
          addPendingAttachment(agentPath, {
            name: f.name || res.name || agentPath.split('/').pop(),
            isImage: isImg,
            previewUrl,
          });
          uploadedPaths.push(agentPath);
        }
      }
      if (uploadedPaths.length) {
        showToast(`已添加 ${uploadedPaths.length} 个附件，输入说明后即可发送`);
      }
    } catch (err) {
      showToast(`上传失败：${err.message}`, true);
    } finally {
      el.chatUploadBtn.textContent = oldLabel;
      el.chatUploadBtn.disabled = !state.currentSession;
    }
  }

  function openPreviewModal(title, imgUrl) {
    el.previewTitle.textContent = title || '图片预览';
    el.previewImg.src = imgUrl;
    el.previewOpenLink.href = imgUrl;
    el.previewModal.classList.remove('hidden');
  }

  function closePreviewModal() {
    el.previewModal.classList.add('hidden');
    el.previewImg.src = '';
  }

  let activeFilesTab = 'uploads';
  let currentZipItems = [];
  const selectedZipKeys = new Set();
  const filesChkAllEl = document.getElementById('files-chk-all');
  const filesSelInfoEl = document.getElementById('files-sel-info');
  const filesZipBtnEl = document.getElementById('files-zip-btn');

  function updateWebosZipBar() {
    if (!filesChkAllEl || !filesSelInfoEl || !filesZipBtnEl) return;
    const sel = currentZipItems.filter((x) => selectedZipKeys.has(x.key));
    const total = sel.reduce((a, x) => a + (x.isDir ? 0 : (x.size || 0)), 0);
    const hasDir = sel.some((x) => x.isDir);
    filesSelInfoEl.textContent = sel.length ? `已选 ${sel.length} 项${hasDir ? '（含文件夹）' : ` · ${formatBytes(total)}`}` : '已选 0 项';
    filesZipBtnEl.disabled = sel.length === 0;
    filesChkAllEl.checked = currentZipItems.length > 0 && sel.length === currentZipItems.length;
    filesChkAllEl.indeterminate = sel.length > 0 && sel.length < currentZipItems.length;
  }

  function resetWebosZipSelection() {
    selectedZipKeys.clear();
    currentZipItems = [];
    updateWebosZipBar();
  }

  async function triggerWebosZipDownload() {
    const items = [...selectedZipKeys];
    if (!items.length || !filesZipBtnEl) return;
    filesZipBtnEl.disabled = true;
    filesZipBtnEl.textContent = '打包中…';
    try {
      const data = await api('/api/files/zip', {
        method: 'POST',
        headers: { 'X-WebOS-Request': '1' },
        body: JSON.stringify({ scope: activeFilesTab, items }),
      });
      const a = document.createElement('a');
      a.href = data.downloadUrl;
      a.download = data.filename || 'archive.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast(`已开始下载 ${data.filename}（${data.fileCount} 个文件）`);
    } catch (err) {
      showToast(`打包失败：${err.message}`, true);
    } finally {
      filesZipBtnEl.textContent = '📦 打包下载 ZIP';
      updateWebosZipBar();
    }
  }

  function switchFilesTab(tab) {
    activeFilesTab = tab;
    resetWebosZipSelection();
    const isUploads = tab === 'uploads';
    const isExports = tab === 'exports';
    const isGdrive = tab === 'gdrive';
    const isWorkspace = tab === 'workspace';
    const isBrowse = isGdrive || isWorkspace;

    el.tabUploadsBtn.classList.toggle('active', isUploads);
    el.tabExportsBtn.classList.toggle('active', isExports);
    el.tabGdriveBtn.classList.toggle('active', isGdrive);
    el.tabWorkspaceBtn.classList.toggle('active', isWorkspace);

    el.paneUploads.classList.toggle('hidden', !isUploads);
    el.paneExports.classList.toggle('hidden', !isExports);
    el.paneBrowse.classList.toggle('hidden', !isBrowse);

    if (isUploads) loadUploads();
    else if (isExports) loadExports();
    else if (isGdrive) loadBrowseDir('gdrive', '');
    else if (isWorkspace) loadBrowseDir('workspace', '');
  }

  async function loadBrowseDir(root, sub = '') {
    state.browseRoot = root;
    state.browseSub = sub;
    resetWebosZipSelection();
    el.browseList.innerHTML = '<div class="muted" style="padding:14px;text-align:center;">正在读取目录…</div>';
    el.browseNotice.textContent =
      root === 'gdrive'
        ? '只读浏览已挂载的云盘目录（gdrive），点「插入对话」即可让 AI 直接读取。'
        : '只读浏览主工作区（自动跳过 node_modules / .git / .venv 等目录），点「插入对话」即可引用。';

    try {
      const q = `root=${encodeURIComponent(root)}${sub ? `&sub=${encodeURIComponent(sub)}` : ''}`;
      const data = await api(`/api/browse?${q}`);
      state.browseDisplayPath = data.displayPath || '';

      const crumbs = data.breadcrumbs || [];
      el.browseBreadcrumbs.innerHTML = crumbs
        .map((c, idx) => {
          const isLast = idx === crumbs.length - 1;
          const sep = idx > 0 ? '<span class="crumb-sep">/</span>' : '';
          if (isLast) {
            return `${sep}<span class="crumb-current">${window.escapeHtml(c.label)}</span>`;
          }
          return `${sep}<button type="button" class="crumb-btn" data-crumb-sub="${window.escapeHtml(c.sub)}">${window.escapeHtml(c.label)}</button>`;
        })
        .join('');

      const entries = data.entries || [];
      if (!entries.length) {
        el.browseList.innerHTML = '<div class="muted" style="padding:14px;text-align:center;">该文件夹为空</div>';
        updateWebosZipBar();
        return;
      }

      currentZipItems = entries.map((item) => ({ key: item.sub, size: item.size || 0, isDir: item.type === 'dir' }));
      const rowsHtml = entries
        .map((item) => {
          if (item.type === 'dir') {
            return `
              <div class="file-row dir-row" data-browse-dir="${window.escapeHtml(item.sub)}">
                <input type="checkbox" class="files-chk webos-zip-chk" data-zip-key="${window.escapeHtml(item.sub)}" />
                <div class="file-main">
                  <div class="file-icon">📁</div>
                  <div class="file-info">
                    <div class="file-name" title="${window.escapeHtml(item.name)}">${window.escapeHtml(item.name)}</div>
                    <div class="file-meta">文件夹 · ${window.escapeHtml(shortPath(item.agent_path))}</div>
                  </div>
                </div>
                <div class="file-actions">
                  <button type="button" class="btn btn-ghost btn-sm" data-browse-open="${window.escapeHtml(item.sub)}">打开</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-browse-insert="${window.escapeHtml(item.agent_path)}">插入路径</button>
                </div>
              </div>
            `;
          }

          const previewUrl = `${BASE}/api/browse/preview?root=${encodeURIComponent(root)}&sub=${encodeURIComponent(item.sub)}`;
          const icon = item.is_image ? '🖼️' : '📄';
          const previewBtn = (item.is_image || item.is_text)
            ? `<button type="button" class="btn btn-ghost btn-sm" data-browse-preview="${window.escapeHtml(previewUrl)}" data-browse-name="${window.escapeHtml(item.name)}" data-browse-is-img="${item.is_image && !item.name.toLowerCase().endsWith('.svg') ? '1' : '0'}">预览</button>`
            : '';
          return `
            <div class="file-row">
              <input type="checkbox" class="files-chk webos-zip-chk" data-zip-key="${window.escapeHtml(item.sub)}" />
              <div class="file-main">
                <div class="file-icon">${icon}</div>
                <div class="file-info">
                  <div class="file-name" title="${window.escapeHtml(item.name)}">${window.escapeHtml(item.name)}</div>
                  <div class="file-meta">${window.escapeHtml(formatBytes(item.size))} · ${window.escapeHtml(item.mtime || '')}</div>
                </div>
              </div>
              <div class="file-actions">
                <button type="button" class="btn btn-primary btn-sm" data-browse-insert="${window.escapeHtml(item.agent_path)}">插入对话</button>
                ${previewBtn}
                <button type="button" class="btn btn-ghost btn-sm" data-browse-copy="${window.escapeHtml(item.agent_path)}">复制路径</button>
              </div>
            </div>
          `;
        })
        .join('');

      const truncHint = data.truncated
        ? '<div class="muted" style="padding:8px;text-align:center;font-size:12px;">目录文件较多，当前仅显示前 300 项</div>'
        : '';
      el.browseList.innerHTML = rowsHtml + truncHint;
      updateWebosZipBar();
    } catch (err) {
      el.browseList.innerHTML = `<div class="error-text" style="padding:14px;text-align:center;">读取失败：${window.escapeHtml(err.message)}</div>`;
    }
  }

  function openFilesModal(tab = 'uploads') {
    el.filesModal.classList.remove('hidden');
    switchFilesTab(tab);
  }

  function closeFilesModal() {
    el.filesModal.classList.add('hidden');
  }

  async function loadUploads() {
    resetWebosZipSelection();
    el.uploadsList.innerHTML = '<div class="muted" style="padding:14px;text-align:center;">正在加载上传目录…</div>';
    try {
      const data = await api('/api/uploads');
      const files = data.files || [];
      if (!files.length) {
        el.uploadsList.innerHTML = '<div class="muted" style="padding:14px;text-align:center;">上传目录暂无文件</div>';
        updateWebosZipBar();
        return;
      }
      currentZipItems = files.map((f) => ({ key: f.name, size: f.size || 0, isDir: false }));
      el.uploadsList.innerHTML = files
        .map((f) => {
          const rawUrl = `${BASE}/api/uploads/raw/${encodeURIComponent(f.name)}`;
          const uploadsRoot = state.uiConfig?.uploadsDir || '~/uploads';
          const agentPath = f.agent_path || `${uploadsRoot}/${f.name}`;
          const visual = f.is_image
            ? `<img class="file-thumb" src="${window.escapeHtml(rawUrl)}" alt="" loading="lazy" />`
            : '<div class="file-icon">📄</div>';
          return `
            <div class="file-row">
              <input type="checkbox" class="files-chk webos-zip-chk" data-zip-key="${window.escapeHtml(f.name)}" />
              <div class="file-main">
                ${visual}
                <div class="file-info">
                  <div class="file-name" title="${window.escapeHtml(f.name)}">${window.escapeHtml(f.name)}</div>
                  <div class="file-meta">${window.escapeHtml(formatBytes(f.size))} · ${window.escapeHtml(f.mtime || '')}</div>
                </div>
              </div>
              <div class="file-actions">
                <button type="button" class="btn btn-primary btn-sm" data-upload-insert="${window.escapeHtml(agentPath)}">插入对话</button>
                <button type="button" class="btn btn-ghost btn-sm" data-upload-preview="${window.escapeHtml(rawUrl)}" data-upload-name="${window.escapeHtml(f.name)}" data-upload-is-img="${f.is_image ? '1' : '0'}">预览</button>
                <button type="button" class="btn btn-ghost btn-sm" data-upload-copy="${window.escapeHtml(agentPath)}">复制路径</button>
                <button type="button" class="btn btn-ghost btn-sm btn-danger-text" data-upload-del="${window.escapeHtml(f.name)}">删除</button>
              </div>
            </div>
          `;
        })
        .join('');
      updateWebosZipBar();
    } catch (err) {
      el.uploadsList.innerHTML = `<div class="error-text" style="padding:14px;text-align:center;">加载失败：${window.escapeHtml(err.message)}</div>`;
    }
  }

  async function handleModalFilesUpload(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    try {
      for (let i = 0; i < files.length; i++) {
        el.uploadProgressText.textContent = `正在上传 (${i + 1}/${files.length})：${files[i].name}…`;
        await uploadSingleFile(files[i]);
      }
      el.uploadProgressText.textContent = `已成功上传 ${files.length} 个文件`;
      showToast(`已上传 ${files.length} 个文件到 uploads`);
      await loadUploads();
    } catch (err) {
      el.uploadProgressText.textContent = `上传失败：${err.message}`;
      showToast(`上传失败：${err.message}`, true);
    }
  }

  async function loadExports() {
    resetWebosZipSelection();
    el.exportsList.innerHTML = '<div class="muted" style="padding:14px;text-align:center;">正在加载成品目录…</div>';
    try {
      const data = await api('/api/exports');
      const files = data.files || [];
      if (!files.length) {
        el.exportsList.innerHTML = '<div class="muted" style="padding:14px;text-align:center;">成品目录暂无文件</div>';
        updateWebosZipBar();
        return;
      }
      currentZipItems = files.map((f) => ({ key: f.name, size: f.size || 0, isDir: false }));
      el.exportsList.innerHTML = files
        .map((f) => {
          const dlUrl = `${BASE}/api/exports/download/${encodeURIComponent(f.name)}`;
          const inlineUrl = `${dlUrl}?inline=1`;
          const visual = f.is_image
            ? `<img class="file-thumb" src="${window.escapeHtml(inlineUrl)}" alt="" loading="lazy" />`
            : '<div class="file-icon">📦</div>';
          const previewBtn = (f.is_image || f.is_text)
            ? `<button type="button" class="btn btn-ghost btn-sm" data-export-preview="${window.escapeHtml(inlineUrl)}" data-export-name="${window.escapeHtml(f.name)}" data-export-is-img="${f.is_image ? '1' : '0'}">预览</button>`
            : '';
          return `
            <div class="file-row">
              <input type="checkbox" class="files-chk webos-zip-chk" data-zip-key="${window.escapeHtml(f.name)}" />
              <div class="file-main">
                ${visual}
                <div class="file-info">
                  <div class="file-name" title="${window.escapeHtml(f.name)}">${window.escapeHtml(f.name)}</div>
                  <div class="file-meta">${window.escapeHtml(formatBytes(f.size))} · ${window.escapeHtml(f.mtime || '')}</div>
                </div>
              </div>
              <div class="file-actions">
                ${previewBtn}
                <a class="btn btn-primary btn-sm" href="${window.escapeHtml(dlUrl)}" download="${window.escapeHtml(f.name)}">下载</a>
                <button type="button" class="btn btn-ghost btn-sm btn-danger-text" data-export-del="${window.escapeHtml(f.name)}">删除</button>
              </div>
            </div>
          `;
        })
        .join('');
      updateWebosZipBar();
    } catch (err) {
      el.exportsList.innerHTML = `<div class="error-text" style="padding:14px;text-align:center;">加载失败：${window.escapeHtml(err.message)}</div>`;
    }
  }

  function formatGB(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '—';
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d} 天 ${h} 小时 ${m} 分钟`;
    if (h > 0) return `${h} 小时 ${m} 分钟`;
    return `${m} 分钟`;
  }

  function openExportModal() {
    if (!state.currentSessionId) return;
    el.exportResultMsg.classList.add('hidden');
    el.exportResultMsg.classList.remove('error');
    el.exportResultMsg.textContent = '';
    el.exportModal.classList.remove('hidden');
  }

  function closeExportModal() {
    el.exportModal.classList.add('hidden');
  }

  function switchSettingsTab(tab) {
    const isStatus = tab === 'status';
    const isModels = tab === 'models';
    const isRemote = tab === 'remote';
    const isPasswd = tab === 'passwd';
    const isTools = tab === 'tools';
    el.tabSysStatusBtn.classList.toggle('active', isStatus);
    el.tabSysModelsBtn.classList.toggle('active', isModels);
    el.tabSysRemoteBtn.classList.toggle('active', isRemote);
    el.tabSysPasswdBtn.classList.toggle('active', isPasswd);
    el.tabSysToolsBtn.classList.toggle('active', isTools);
    el.paneSysStatus.classList.toggle('hidden', !isStatus);
    el.paneSysModels.classList.toggle('hidden', !isModels);
    el.paneSysRemote.classList.toggle('hidden', !isRemote);
    el.paneSysPasswd.classList.toggle('hidden', !isPasswd);
    el.paneSysTools.classList.toggle('hidden', !isTools);
    if (isStatus) loadSystemStatus();
    else if (isModels) {
      loadOrchestratorSettings(false);
      loadApiKeyStatus();
    } else if (isRemote) {
      loadRemoteControlStatus();
    } else if (isTools) {
      loadSystemTools(false);
    } else {
      el.changePasswdMsg.classList.add('hidden');
      el.curPasswdInput.focus();
    }
  }

  function renderRemoteControlState(st) {
    const active = Boolean(st?.active);
    el.rcStatusBadge.className = `svc-badge ${active ? 'ok' : 'bad'}`;
    el.rcStatusBadge.textContent = active ? '运行中（在线）' : '已停止';

    const parts = [];
    if (st?.instanceName) parts.push(`设备名：${st.instanceName}`);
    if (st?.signedInAs) parts.push(`账号：${st.signedInAs}`);
    if (active && st?.activeSince) parts.push(`启动于：${st.activeSince}`);
    el.rcMetaText.textContent = parts.length
      ? parts.join(' · ')
      : active
        ? '远程控制后台服务运行中'
        : '当前未开启手机远程控制守护服务';

    if (st?.instanceName) {
      el.rcNameInput.value = st.instanceName;
    }
    el.rcStartBtn.textContent = active ? '更新设备名 / 重启' : '开启远程控制';
    el.rcStopBtn.disabled = !active;
  }

  async function loadRemoteControlStatus() {
    el.rcMsg.className = 'hidden';
    el.rcMsg.textContent = '';
    try {
      const st = await api('/api/remote-control/status');
      renderRemoteControlState(st);
    } catch (err) {
      el.rcStatusBadge.className = 'svc-badge bad';
      el.rcStatusBadge.textContent = '查询失败';
      el.rcMetaText.textContent = err.message;
    }
  }

  async function handleStartRemoteControl() {
    el.rcMsg.className = 'hidden';
    el.rcStartBtn.disabled = true;
    el.rcStopBtn.disabled = true;
    try {
      const name = el.rcNameInput.value.trim();
      const st = await api('/api/remote-control/start', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      renderRemoteControlState(st);
      el.rcMsg.className = 'export-result-msg';
      el.rcMsg.textContent = st.active
        ? `手机远程控制已在线！在手机 APP 设备列表中查找「${st.instanceName || name}」即可连接。`
        : '已提交启动指令，请稍候点击刷新查看状态。';
      showToast('手机远程控制已开启');
    } catch (err) {
      el.rcMsg.className = 'export-result-msg error';
      el.rcMsg.textContent = err.message;
    } finally {
      el.rcStartBtn.disabled = false;
      await loadRemoteControlStatus();
    }
  }

  async function handleStopRemoteControl() {
    if (!window.confirm('确定要停止手机远程控制服务吗？（停止后不影响网页版 WebOS 使用）')) return;
    el.rcMsg.className = 'hidden';
    el.rcStartBtn.disabled = true;
    el.rcStopBtn.disabled = true;
    try {
      const st = await api('/api/remote-control/stop', {
        method: 'POST',
        body: '{}',
      });
      renderRemoteControlState(st);
      el.rcMsg.className = 'export-result-msg';
      el.rcMsg.textContent = '已停止手机远程控制守护服务。';
      showToast('手机远程控制已停止');
    } catch (err) {
      el.rcMsg.className = 'export-result-msg error';
      el.rcMsg.textContent = err.message;
    } finally {
      el.rcStartBtn.disabled = false;
      await loadRemoteControlStatus();
    }
  }

  const ORCH_LEVEL_ORDER = ['low', 'medium', 'high', 'xhigh'];
  const ORCH_LEVEL_LABELS = {
    low: '低档',
    medium: '中档',
    high: '高档',
    xhigh: '更高档',
  };

  function groupRoleModelsByFamily(roleModels) {
    const map = new Map();
    for (const m of roleModels || []) {
      const idMatch = String(m.id || '').match(/^(.+?)-(low|medium|high|xhigh)$/i);
      const nameMatch = String(m.name || '').match(/^(.+?)\s*\((low|medium|high|xhigh|extra)\)$/i);
      const baseId = idMatch ? idMatch[1] : m.id;
      const levelKey = idMatch ? idMatch[2].toLowerCase() : null;
      const baseName = nameMatch ? nameMatch[1].trim() : m.name;

      let fam = map.get(baseId);
      if (!fam) {
        fam = { baseId, baseName, variants: [] };
        map.set(baseId, fam);
      }
      fam.variants.push({
        id: m.id,
        name: m.name,
        level: levelKey,
        levelLabel: levelKey ? (ORCH_LEVEL_LABELS[levelKey] || levelKey) : '默认',
      });
    }

    const families = [...map.values()];
    for (const fam of families) {
      fam.variants.sort((a, b) => {
        const ia = ORCH_LEVEL_ORDER.indexOf(a.level);
        const ib = ORCH_LEVEL_ORDER.indexOf(b.level);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });
    }
    return families;
  }

  function getOrchRoleControls(role) {
    if (role === 'planner') {
      return {
        select: el.orchPlannerSelect,
        wrap: el.orchPlannerSliderWrap,
        slider: el.orchPlannerSlider,
        label: el.orchPlannerLevelLabel,
        ticks: el.orchPlannerTicks,
        preferredLevel: 'high',
      };
    }
    return {
      select: el.orchExecutorSelect,
      wrap: el.orchExecutorSliderWrap,
      slider: el.orchExecutorSlider,
      label: el.orchExecutorLevelLabel,
      ticks: el.orchExecutorTicks,
      preferredLevel: 'medium',
    };
  }

  function syncOrchSlider(role, desiredLevelOrIdx = null) {
    const ctrl = getOrchRoleControls(role);
    const baseId = ctrl.select.value;
    const fam = state.orchFamilies.find((f) => f.baseId === baseId);

    if (!fam || fam.variants.length <= 1) {
      ctrl.wrap.classList.add('hidden');
      ctrl.ticks.innerHTML = '';
      return;
    }

    ctrl.wrap.classList.remove('hidden');
    ctrl.slider.min = '0';
    ctrl.slider.max = String(fam.variants.length - 1);

    let idx;
    if (typeof desiredLevelOrIdx === 'number' && Number.isFinite(desiredLevelOrIdx)) {
      idx = Math.max(0, Math.min(fam.variants.length - 1, desiredLevelOrIdx));
    } else if (typeof desiredLevelOrIdx === 'string' && desiredLevelOrIdx) {
      idx = fam.variants.findIndex((v) => v.level === desiredLevelOrIdx);
      if (idx === -1) idx = fam.variants.findIndex((v) => v.level === ctrl.preferredLevel);
      if (idx === -1) idx = fam.variants.length - 1;
    } else {
      const curIdx = Number(ctrl.slider.value);
      idx = Number.isFinite(curIdx) ? Math.max(0, Math.min(fam.variants.length - 1, curIdx)) : 0;
    }

    ctrl.slider.value = String(idx);
    const activeVariant = fam.variants[idx];
    ctrl.label.textContent = activeVariant.levelLabel;
    ctrl.ticks.innerHTML = fam.variants
      .map(
        (v, i) =>
          `<button type="button" class="orch-tick-btn ${i === idx ? 'active' : ''}" data-orch-role="${role}" data-orch-idx="${i}">${window.escapeHtml(v.levelLabel)}</button>`
      )
      .join('');
  }

  function getSelectedOrchModelId(role) {
    const ctrl = getOrchRoleControls(role);
    const baseId = ctrl.select.value;
    if (!baseId) return '';
    const fam = state.orchFamilies.find((f) => f.baseId === baseId);
    if (!fam || !fam.variants.length) return '';
    if (fam.variants.length === 1) return fam.variants[0].id;
    const idx = Math.max(0, Math.min(fam.variants.length - 1, Number(ctrl.slider.value) || 0));
    return fam.variants[idx].id;
  }

  function applySavedOrchValue(role, savedVal) {
    const ctrl = getOrchRoleControls(role);
    if (!savedVal) {
      ctrl.select.value = '';
      syncOrchSlider(role);
      return;
    }
    for (const fam of state.orchFamilies) {
      const vIdx = fam.variants.findIndex((v) => v.id === savedVal || v.name === savedVal);
      if (vIdx !== -1) {
        ctrl.select.value = fam.baseId;
        syncOrchSlider(role, vIdx);
        return;
      }
    }
    ctrl.select.value = '';
    syncOrchSlider(role);
  }

  async function reloadCurrentSessionControls() {
    if (!state.currentSessionId || state.currentSession?.running) return;
    try {
      const cwd = state.currentSession?.cwd || '';
      const q = cwd ? `?cwd=${encodeURIComponent(cwd)}` : '';
      const data = await api(`/api/sessions/${encodeURIComponent(state.currentSessionId)}${q}`);
      if (state.currentSession && data.session && state.currentSession.sessionId === data.session.sessionId) {
        state.currentSession.configOptions = data.session.configOptions;
        state.currentSession.models = data.session.models;
        state.currentSession.modes = data.session.modes;
        if (data.session.stats) state.currentSession.stats = data.session.stats;
        renderControls(state.currentSession);
        renderHudStats();
      }
    } catch {
      // ignore background refresh error
    }
  }

  async function loadOrchestratorSettings(forceRefresh = false) {
    el.orchMsg.className = 'hidden';
    el.orchMsg.textContent = '';
    el.orchPlannerSelect.innerHTML = '<option value="">正在加载模型列表…</option>';
    el.orchExecutorSelect.innerHTML = '<option value="">正在加载模型列表…</option>';
    el.orchPlannerSliderWrap.classList.add('hidden');
    el.orchExecutorSliderWrap.classList.add('hidden');

    try {
      const data = await api(`/api/models/orchestrator${forceRefresh ? '?refresh=1' : ''}`);
      const roleModels = data.roleModels || [];
      const orch = data.orchestrator || { planner: '', executor: '' };
      state.orchFamilies = groupRoleModelsByFamily(roleModels);
      // Default to checked when user opens or has already enabled it
      el.orchDefaultNewChat.checked =
        data.defaultNewChatOrchestrator === true ||
        (data.defaultNewChatOrchestrator === false && !orch.planner && !orch.executor);

      const buildOpts = (defaultLabel) =>
        `<option value="">${window.escapeHtml(defaultLabel)}</option>` +
        state.orchFamilies
          .map((f) => `<option value="${window.escapeHtml(f.baseId)}">${window.escapeHtml(f.baseName)}</option>`)
          .join('');

      el.orchPlannerSelect.innerHTML = buildOpts('系统默认（推荐旗舰模型）');
      el.orchExecutorSelect.innerHTML = buildOpts('系统默认（推荐快速模型）');

      applySavedOrchValue('planner', orch.planner);
      applySavedOrchValue('executor', orch.executor);
    } catch (err) {
      el.orchMsg.className = 'export-result-msg error';
      el.orchMsg.textContent = `加载模型设置失败：${err.message}`;
    }
  }

  async function saveOrchestratorSettings() {
    el.orchMsg.className = 'hidden';
    el.orchSaveBtn.disabled = true;
    try {
      const planner = getSelectedOrchModelId('planner');
      const executor = getSelectedOrchModelId('executor');
      const defaultNewChatOrchestrator = Boolean(el.orchDefaultNewChat.checked);
      const res = await api('/api/models/orchestrator', {
        method: 'POST',
        body: JSON.stringify({ planner, executor, defaultNewChatOrchestrator }),
      });

      const defaultNote = res.defaultNewChatOrchestrator
        ? '后续新建对话将默认启用 Orchestrator 模式（当前对话保持原模型不变）。'
        : '配方已保存（当前对话与新建对话均保持原默认模型）。';
      el.orchMsg.className = 'export-result-msg';
      el.orchMsg.textContent = defaultNote;
      showToast('Orchestrator 设置已保存');
      await reloadCurrentSessionControls();
    } catch (err) {
      el.orchMsg.className = 'export-result-msg error';
      el.orchMsg.textContent = err.message;
    } finally {
      el.orchSaveBtn.disabled = false;
    }
  }

  function renderApiKeyState(st) {
    const isGemini = st?.provider === 'gemini';
    const configured = Boolean(st?.configured);

    el.apikeyProviderBadge.className = `svc-badge ${isGemini ? 'warn' : 'ok'}`;
    el.apikeyProviderBadge.textContent = isGemini
      ? '当前：Google AI Studio API 密钥'
      : '当前：Google 账号套餐';

    el.apikeyStatusText.textContent = configured
      ? `已安全保存在本机（600权限）：${st.masked}`
      : '尚未保存密钥（保存在 ~/.config/agent-secrets.env，绝不回显明文）';

    el.apikeyClearBtn.disabled = !configured;
    el.providerAccountBtn.className = `btn btn-sm ${!isGemini ? 'btn-primary' : 'btn-ghost'}`;
    el.providerGeminiBtn.className = `btn btn-sm ${isGemini ? 'btn-primary' : 'btn-ghost'}`;
    el.providerAccountBtn.disabled = !isGemini;
    el.providerGeminiBtn.disabled = isGemini || !configured;
  }

  async function loadApiKeyStatus() {
    el.apikeyMsg.className = 'hidden';
    el.apikeyMsg.textContent = '';
    try {
      const st = await api('/api/models/apikey');
      renderApiKeyState(st);
    } catch (err) {
      el.apikeyStatusText.textContent = `读取失败：${err.message}`;
    }
  }

  async function handleSaveApiKey() {
    el.apikeyMsg.className = 'hidden';
    const key = el.apikeyInput.value.trim();
    if (!key) {
      el.apikeyMsg.className = 'export-result-msg error';
      el.apikeyMsg.textContent = '请先粘贴你的 Google AI Studio API 密钥。';
      return;
    }
    el.apikeySaveBtn.disabled = true;
    try {
      const res = await api('/api/models/apikey', {
        method: 'POST',
        body: JSON.stringify({ apiKey: key }),
      });
      el.apikeyInput.value = '';
      renderApiKeyState(res);
      el.apikeyMsg.className = 'export-result-msg';
      el.apikeyMsg.textContent =
        res.provider === 'gemini'
          ? `密钥已更新（${res.masked}）并已生效。`
          : `密钥已安全保存（${res.masked}）。当前仍使用「Google 账号套餐」，需要时点击下方「API 密钥计费」即可一键切换。`;
      showToast('Google AI Studio API 密钥已安全保存');
    } catch (err) {
      el.apikeyMsg.className = 'export-result-msg error';
      el.apikeyMsg.textContent = err.message;
    } finally {
      el.apikeySaveBtn.disabled = false;
    }
  }

  async function handleClearApiKey() {
    if (!window.confirm('确定要清除已保存的 Google AI Studio API 密钥并切回 Google 账号套餐吗？')) return;
    el.apikeyClearBtn.disabled = true;
    el.apikeyMsg.className = 'hidden';
    try {
      const res = await api('/api/models/apikey', { method: 'DELETE' });
      el.apikeyInput.value = '';
      renderApiKeyState(res);
      el.apikeyMsg.className = 'export-result-msg';
      el.apikeyMsg.textContent = '已清除密钥并切回「Google 账号套餐」模式。';
      showToast('已清除 API 密钥并切回账号套餐');
      refreshHudQuota(true);
      loadOrchestratorSettings(true);
      reloadCurrentSessionControls();
    } catch (err) {
      el.apikeyMsg.className = 'export-result-msg error';
      el.apikeyMsg.textContent = err.message;
      el.apikeyClearBtn.disabled = false;
    }
  }

  async function handleSwitchProvider(targetProvider) {
    const label = targetProvider === 'gemini' ? 'Google AI Studio API 密钥计费' : 'Google 账号套餐';
    if (
      targetProvider === 'gemini' &&
      !window.confirm('确认切换为「Google AI Studio API 密钥」按量计费模式吗？（恢复账号套餐额度后可随时一键切回）')
    ) {
      return;
    }
    el.providerAccountBtn.disabled = true;
    el.providerGeminiBtn.disabled = true;
    el.apikeyMsg.className = 'hidden';
    try {
      const res = await api('/api/models/provider', {
        method: 'POST',
        body: JSON.stringify({ provider: targetProvider }),
      });
      renderApiKeyState(res);
      el.apikeyMsg.className = 'export-result-msg';
      el.apikeyMsg.textContent = `已切换至「${label}」并刷新后台引擎，下一条消息立即生效。`;
      showToast(`已切换至：${label}`);
      refreshHudQuota(true);
      loadOrchestratorSettings(true);
      reloadCurrentSessionControls();
    } catch (err) {
      el.apikeyMsg.className = 'export-result-msg error';
      el.apikeyMsg.textContent = err.message;
      await loadApiKeyStatus();
    }
  }

  function resolveTheme(pref) {
    if (pref === 'dark') return 'dark';
    if (pref === 'auto') {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    return 'light';
  }

  function getSkinMeta(skinId) {
    return SKINS.find((s) => s.id === skinId) || SKINS[0];
  }

  function renderSkinPickers() {
    const buildCards = (showDesc) =>
      SKINS.map(
        (s) => `
          <button
            type="button"
            class="skin-card${s.id === state.skinPref ? ' active' : ''}"
            data-skin-id="${s.id}"
            title="${window.escapeHtml(s.name)} — ${window.escapeHtml(s.desc)}"
          >
            <span class="skin-swatch skin-swatch-${s.id}" aria-hidden="true"></span>
            <span class="skin-card-meta">
              <div class="skin-card-name">${window.escapeHtml(s.name)}</div>
              ${showDesc ? `<div class="skin-card-desc">${window.escapeHtml(s.desc)}</div>` : ''}
            </span>
            <span class="skin-card-check" aria-hidden="true">✓</span>
          </button>
        `
      ).join('');

    if (el.popSkinGrid) el.popSkinGrid.innerHTML = buildCards(false);
    if (el.settingsSkinGrid) el.settingsSkinGrid.innerHTML = buildCards(true);
  }

  function syncSkinPickerActive() {
    const cur = getSkinMeta(state.skinPref);
    if (el.popCurrentSkinName) el.popCurrentSkinName.textContent = cur.name;
    document.querySelectorAll('.skin-card[data-skin-id]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.skinId === state.skinPref);
    });
    updateAppearanceBtnMeta();
  }

  function updateAppearanceBtnMeta() {
    if (!el.topbarThemeBtn) return;
    const resolved = resolveTheme(state.themePref);
    const skinMeta = getSkinMeta(state.skinPref);
    el.topbarThemeBtn.textContent = '🎨 外观';
    el.topbarThemeBtn.title = `当前：${resolved === 'dark' ? '深色' : '浅色'} · ${skinMeta.name}（点击切换）`;
  }

  function syncMetaThemeColor() {
    const meta = document.getElementById('meta-theme-color');
    if (!meta) return;
    const isSolid = (v) => v && (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v) || /^rgb\(/i.test(v));
    const cs = getComputedStyle(document.documentElement);
    const surface = cs.getPropertyValue('--surface').trim();
    const bg = cs.getPropertyValue('--bg').trim();
    const resolved = resolveTheme(state.themePref);
    const fallback = resolved === 'dark' ? '#0f172a' : '#f5f7fa';
    meta.setAttribute('content', isSolid(surface) ? surface : (isSolid(bg) ? bg : fallback));
  }

  function applySkin(skinId, persist = false) {
    const valid = getSkinMeta(skinId).id;
    state.skinPref = valid;
    if (persist) {
      try {
        localStorage.setItem('webos_skin', state.skinPref);
      } catch {}
    }
    document.documentElement.dataset.skin = state.skinPref;
    syncSkinPickerActive();
    syncMetaThemeColor();
  }

  function positionAppearancePopover() {
    if (!el.appearancePopover || !el.topbarThemeBtn) return;
    const pop = el.appearancePopover;
    const rect = el.topbarThemeBtn.getBoundingClientRect();
    const popW = pop.offsetWidth || 316;
    const popH = pop.offsetHeight || 300;
    const margin = 10;

    let left = rect.right - popW;
    if (left < margin) left = margin;
    if (left + popW > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - popW - margin);
    }

    let top = rect.bottom + 8;
    if (top + popH > window.innerHeight - margin) {
      top = Math.max(margin, window.innerHeight - popH - margin);
    }

    pop.style.left = `${Math.round(left)}px`;
    pop.style.right = 'auto';
    pop.style.top = `${Math.round(top)}px`;
  }

  function openAppearancePopover() {
    if (!el.appearancePopover) return;
    el.appearancePopover.classList.remove('hidden');
    if (el.topbarThemeBtn) el.topbarThemeBtn.setAttribute('aria-expanded', 'true');
    positionAppearancePopover();
  }

  function closeAppearancePopover() {
    if (!el.appearancePopover) return;
    el.appearancePopover.classList.add('hidden');
    if (el.topbarThemeBtn) el.topbarThemeBtn.setAttribute('aria-expanded', 'false');
  }

  function toggleAppearancePopover() {
    if (!el.appearancePopover) return;
    if (el.appearancePopover.classList.contains('hidden')) {
      openAppearancePopover();
    } else {
      closeAppearancePopover();
    }
  }

  function applyTheme(pref, persist = false) {
    state.themePref = pref === 'dark' || pref === 'auto' ? pref : 'light';
    if (persist) {
      try {
        localStorage.setItem('webos_theme', state.themePref);
      } catch {}
    }
    const resolved = resolveTheme(state.themePref);
    document.documentElement.dataset.theme = resolved;
    updateAppearanceBtnMeta();
    syncMetaThemeColor();

    const setBtn = (btn, active) => {
      if (!btn) return;
      btn.classList.toggle('btn-primary', active);
      btn.classList.toggle('btn-ghost', !active);
    };
    setBtn(el.themeLightBtn, state.themePref === 'light');
    setBtn(el.themeDarkBtn, state.themePref === 'dark');
    setBtn(el.themeAutoBtn, state.themePref === 'auto');
    setBtn(el.popThemeLightBtn, state.themePref === 'light');
    setBtn(el.popThemeDarkBtn, state.themePref === 'dark');
    setBtn(el.popThemeAutoBtn, state.themePref === 'auto');
  }

  function openSettingsModal(tab = 'status') {
    closeAppearancePopover();
    el.toggleShowWebosProject.checked = Boolean(state.showSystemProject);
    applyTheme(state.themePref, false);
    syncSkinPickerActive();
    el.settingsModal.classList.remove('hidden');
    switchSettingsTab(tab);
  }

  function closeSettingsModal() {
    el.settingsModal.classList.add('hidden');
  }

  async function loadSystemStatus() {
    el.sysStatusBody.innerHTML = '<div class="muted">正在读取云电脑运行状态…</div>';
    try {
      const s = await api('/api/system/status');
      const memPct = s.memory?.usedPercent ?? 0;
      const memCls = memPct > 85 ? 'low' : memPct > 65 ? 'mid' : '';
      const diskPct = s.disk?.usedPercent ?? 0;
      const diskCls = diskPct > 85 ? 'low' : diskPct > 70 ? 'mid' : '';
      const svcsHtml = (s.services || [])
        .map((svc) => `
          <div class="svc-item">
            <span>${window.escapeHtml(svc.label)}</span>
            <span class="svc-badge ${svc.active ? 'ok' : 'bad'}">${svc.active ? '运行中' : window.escapeHtml(svc.status)}</span>
          </div>
        `)
        .join('');

      el.sysStatusBody.innerHTML = `
        <div class="status-grid">
          <div class="status-card">
            <div class="status-card-title">内存使用</div>
            <div class="status-card-val">${window.escapeHtml(formatGB(s.memory?.usedBytes))} / ${window.escapeHtml(formatGB(s.memory?.totalBytes))} (${memPct}%)</div>
            <div class="progress-track"><div class="progress-fill ${memCls}" style="width:${Math.min(100, memPct)}%"></div></div>
            <div class="usage-meta">可用：${window.escapeHtml(formatGB(s.memory?.availableBytes))}</div>
          </div>
          <div class="status-card">
            <div class="status-card-title">磁盘空间 (/)</div>
            <div class="status-card-val">${s.disk ? `${window.escapeHtml(formatGB(s.disk.usedBytes))} / ${window.escapeHtml(formatGB(s.disk.totalBytes))} (${diskPct}%)` : '未知'}</div>
            <div class="progress-track"><div class="progress-fill ${diskCls}" style="width:${Math.min(100, diskPct)}%"></div></div>
            <div class="usage-meta">剩余可用：${s.disk ? window.escapeHtml(formatGB(s.disk.availableBytes)) : '—'}</div>
          </div>
          <div class="status-card">
            <div class="status-card-title">处理器与负载</div>
            <div class="status-card-val">${s.cpuCount} 核心 · 负载 ${(s.loadAvg || []).join(' / ')}</div>
            <div class="usage-meta">主机名：${window.escapeHtml(s.hostname || '')}</div>
          </div>
          <div class="status-card">
            <div class="status-card-title">持续运行时长</div>
            <div class="status-card-val">系统：${window.escapeHtml(formatDuration(s.uptimeSec))}</div>
            <div class="usage-meta">WebOS 服务：${window.escapeHtml(formatDuration(s.webosUptimeSec))}</div>
          </div>
        </div>
        <div class="small-label" style="margin-bottom:6px;">关键守护服务状态</div>
        <div class="svc-list">${svcsHtml}</div>
      `;
    } catch (err) {
      el.sysStatusBody.innerHTML = `<div class="error-text">读取失败：${window.escapeHtml(err.message)}</div>`;
    }
  }

  async function loadSystemTools(forceRefresh = false) {
    el.sysToolsBody.innerHTML = '<div class="muted">正在查询插件与 MCP 列表…</div>';
    try {
      const data = await api(`/api/system/tools${forceRefresh ? '?refresh=1' : ''}`);
      el.sysToolsBody.innerHTML = `
        <div class="tools-section">
          <h4>已安装插件（agy plugin list）</h4>
          <pre class="tools-pre">${window.escapeHtml(data.pluginsRaw || '暂无')}</pre>
        </div>
        <div class="tools-section">
          <h4>MCP 工具服务（agy mcp list）</h4>
          <pre class="tools-pre">${window.escapeHtml(data.mcpRaw || '暂无')}</pre>
        </div>
      `;
    } catch (err) {
      el.sysToolsBody.innerHTML = `<div class="error-text">查询失败：${window.escapeHtml(err.message)}</div>`;
    }
  }

  function formatTokensCompact(n) {
    const v = Number(n) || 0;
    if (v <= 0) return '0';
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
    return String(Math.round(v));
  }

  function formatDurationCn(ms) {
    const totalSec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (totalSec === 0) return '0秒';
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return `${h}小时${m}分`;
    if (m > 0) return `${m}分${s}秒`;
    return `${s}秒`;
  }

  function formatTtft(ms) {
    const v = Number(ms) || 0;
    if (v <= 0) return '—';
    const sec = v / 1000;
    return sec >= 10 ? `${Math.round(sec)}秒` : `${sec.toFixed(1)}秒`;
  }

  function clampHudPosition() {
    const hud = state.hud;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 12;

    if (!hud.open) {
      el.hudWidget.classList.add('hidden');
      el.hudPill.classList.add('hidden');
      return;
    }

    if (hud.minimized) {
      el.hudWidget.classList.add('hidden');
      el.hudPill.classList.remove('hidden');
      const pw = el.hudPill.offsetWidth || 170;
      const ph = el.hudPill.offsetHeight || 34;
      const y = Math.min(Math.max(pad, Number.isFinite(hud.y) ? hud.y : vh - ph - 76), Math.max(pad, vh - ph - pad));
      if (hud.dock === 'left') {
        el.hudPill.style.left = `${pad}px`;
        el.hudPill.style.right = 'auto';
      } else if (hud.dock === 'right' || !Number.isFinite(hud.x)) {
        el.hudPill.style.left = `${Math.max(pad, vw - pw - pad)}px`;
        el.hudPill.style.right = 'auto';
      } else {
        const x = Math.min(Math.max(pad, hud.x), Math.max(pad, vw - pw - pad));
        el.hudPill.style.left = `${x}px`;
        el.hudPill.style.right = 'auto';
      }
      el.hudPill.style.top = `${y}px`;
      return;
    }

    el.hudPill.classList.add('hidden');
    el.hudWidget.classList.remove('hidden');
    const ww = el.hudWidget.offsetWidth || 316;
    const wh = el.hudWidget.offsetHeight || 340;
    const y = Math.min(Math.max(pad, Number.isFinite(hud.y) ? hud.y : 68), Math.max(pad, vh - Math.min(wh, vh - 24) - pad));

    let x;
    if (hud.dock === 'left') {
      x = pad;
    } else if (hud.dock === 'right' || !Number.isFinite(hud.x)) {
      x = Math.max(pad, vw - ww - pad);
    } else {
      x = Math.min(Math.max(pad, hud.x), Math.max(pad, vw - ww - pad));
    }
    el.hudWidget.style.left = `${x}px`;
    el.hudWidget.style.top = `${y}px`;
    el.hudWidget.style.right = 'auto';
  }

  function applyHudView() {
    const isQuota = state.hud.tab !== 'stats';
    el.hudTabQuota.classList.toggle('active', isQuota);
    el.hudTabStats.classList.toggle('active', !isQuota);
    el.hudPaneQuota.classList.toggle('hidden', !isQuota);
    el.hudPaneStats.classList.toggle('hidden', isQuota);
    el.topbarHudBtn.classList.toggle('btn-primary', Boolean(state.hud.open && !state.hud.minimized));
    el.topbarHudBtn.classList.toggle('btn-ghost', !Boolean(state.hud.open && !state.hud.minimized));
    clampHudPosition();
    updateHudPillText();
  }

  function updateHudPillText() {
    const provider = state.quotaData?.modelProvider || 'account';
    const g5 = state.quotaData?.structured?.gemini?.fiveHour?.remainingPercent;
    const gw = state.quotaData?.structured?.gemini?.weekly?.remainingPercent;
    const spd = state.currentSession?.stats?.lastTokPerSec;
    const parts = [];
    if (provider === 'gemini') parts.push('🔑 API');
    if (typeof g5 === 'number') parts.push(`Gemini ${g5}%`);
    else if (typeof gw === 'number') parts.push(`周余 ${gw}%`);
    if (spd > 0) parts.push(`${spd} tok/s`);
    el.hudPillText.textContent = parts.length ? parts.join(' · ') : '监控小窗';
  }

  function renderHudBar(label, slot, showTick = false) {
    if (!slot) {
      return `
        <div class="hud-bar-row">
          <div class="hud-bar-labels">
            <span class="hud-bar-left">${window.escapeHtml(label)}</span>
            <span class="hud-pct">—</span>
          </div>
          <div class="hud-track"><div class="hud-fill" style="width:0%"></div></div>
        </div>
      `;
    }
    const pct = Math.max(0, Math.min(100, Number(slot.remainingPercent) || 0));
    const fillCls = pct < 15 ? 'low' : pct < 35 ? 'warn' : '';
    const tickHtml =
      showTick && typeof slot.expectedRemainingPercent === 'number'
        ? `<div class="hud-tick" style="left:${slot.expectedRemainingPercent}%" title="本周均匀消耗参考线 (${slot.expectedRemainingPercent}%)"></div>`
        : '';
    return `
      <div class="hud-bar-row">
        <div class="hud-bar-labels">
          <span class="hud-bar-left">${window.escapeHtml(label)}</span>
          <span class="hud-bar-right">
            ${slot.countdownText ? `<span class="hud-countdown">${window.escapeHtml(slot.countdownText)}</span>` : ''}
            <span class="hud-pct">${pct}%</span>
          </span>
        </div>
        <div class="hud-track">
          <div class="hud-fill ${fillCls}" style="width:${pct}%"></div>
          ${tickHtml}
        </div>
      </div>
    `;
  }

  function renderHudQuota() {
    const data = state.quotaData;
    if (!data) {
      el.hudQuotaContent.innerHTML = '<div class="muted" style="font-size:12px;">正在读取账号额度…</div>';
      return;
    }
    if (data.modelProvider === 'gemini') {
      el.hudQuotaTitle.textContent = '账号额度 · API 密钥模式';
      el.hudQuotaContent.innerHTML = `
        <div class="hud-provider-banner">🔑 当前正使用 Google AI Studio API 密钥按量计费</div>
        <div class="muted" style="font-size:12px;line-height:1.5;">
          当前不消耗 Google 账号的 5h / 周套餐额度。如需切回账号套餐，请打开「系统设置 → 模型设置」。
        </div>
      `;
      updateHudPillText();
      return;
    }
    el.hudQuotaTitle.textContent = data.tierName ? `账号额度 · ${data.tierName}` : '账号额度';
    const g = data.structured?.gemini || {};
    const c = data.structured?.claude || {};
    const wk = g.weekly;

    let pacingHtml = '';
    if (wk && wk.dayIndex) {
      const toneCls = wk.pacingTone === 'good' ? 'hud-pacing-good' : wk.pacingTone === 'warn' ? 'hud-pacing-warn' : '';
      const estText = wk.estDaysLeft !== null ? `预计可撑 ${wk.estDaysLeft} 天` : '按当前速度余量充足';
      pacingHtml = `
        <div class="hud-pacing-grid">
          <div>第 ${wk.dayIndex} / ${wk.totalDays} 天</div>
          <div class="hud-pacing-right ${toneCls}">${window.escapeHtml(wk.pacingLabel || '')}</div>
          <div>后续日均 ${wk.dailyBudgetPercent}%/天</div>
          <div class="hud-pacing-right">${window.escapeHtml(estText)}</div>
        </div>
      `;
    }

    const providerBanner =
      data.modelProvider === 'gemini'
        ? '<div class="hud-provider-banner">🔑 当前正使用 Google AI Studio API 密钥按量计费</div>'
        : '';

    el.hudQuotaContent.innerHTML = `
      ${providerBanner}
      <div class="hud-quota-group">
        <div class="hud-group-title"><span class="hud-dot-purple"></span><span>Gemini</span></div>
        ${renderHudBar('5h', g.fiveHour, false)}
        ${renderHudBar('周', g.weekly, true)}
        ${pacingHtml}
      </div>
      <hr class="hud-divider" />
      <div class="hud-quota-group">
        <div class="hud-group-title"><span class="hud-dot-slate"></span><span>Claude/GPT</span></div>
        ${renderHudBar('5h', c.fiveHour, false)}
        ${renderHudBar('周', c.weekly, false)}
      </div>
    `;
    updateHudPillText();
  }

  async function refreshHudQuota(forceRefresh = false) {
    try {
      const data = await api(`/api/usage${forceRefresh ? '?refresh=1' : ''}`);
      state.quotaData = data;
      renderHudQuota();
    } catch (err) {
      if (!state.quotaData) {
        el.hudQuotaContent.innerHTML = `<div class="error-text" style="font-size:12px;">${window.escapeHtml(err.message)}</div>`;
      }
    }
  }

  function buildSparklineSvg(turns) {
    const W = 260;
    const H = 64;
    const padX = 6;
    const padY = 8;
    const plotW = W - padX * 2;
    const plotH = H - padY * 2;

    if (!turns || turns.length === 0) {
      return `
        <svg class="hud-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
          <line x1="${padX}" y1="${H / 2}" x2="${W - padX}" y2="${H / 2}" stroke="#cbd5e1" stroke-dasharray="3 3" stroke-width="1" />
          <text x="${W / 2}" y="${H / 2 - 6}" text-anchor="middle" fill="#94a3b8" font-size="10">发一条新消息后开始绘制吞吐曲线</text>
        </svg>
      `;
    }

    const speeds = turns.map((t) => Math.max(0, Number(t.tokPerSec) || 0));
    const maxSpeed = Math.max(40, ...speeds) * 1.15;
    const avgSpeed = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    const avgY = padY + plotH * (1 - avgSpeed / maxSpeed);

    const xAt = (idx) =>
      turns.length === 1 ? padX + plotW / 2 : padX + (idx / (turns.length - 1)) * plotW;

    const speedPts = speeds.map((v, i) => [xAt(i), padY + plotH * (1 - v / maxSpeed)]);
    const speedLine = speedPts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const lastPt = speedPts[speedPts.length - 1];
    const firstPt = speedPts[0];
    const areaPath =
      turns.length > 1
        ? `${speedLine} L${lastPt[0].toFixed(1)},${(H - padY).toFixed(1)} L${firstPt[0].toFixed(1)},${(H - padY).toFixed(1)} Z`
        : '';

    const cachePts = turns
      .map((t, i) => (typeof t.cacheHitPct === 'number' ? [xAt(i), padY + plotH * (1 - Math.max(0, Math.min(100, t.cacheHitPct)) / 100)] : null))
      .filter(Boolean);
    const cacheLine = cachePts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const lastCache = cachePts.length ? cachePts[cachePts.length - 1] : null;

    return `
      <svg class="hud-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="hudSpeedFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#8b5cf6" stop-opacity="0.28" />
            <stop offset="100%" stop-color="#8b5cf6" stop-opacity="0.02" />
          </linearGradient>
        </defs>
        <line x1="${padX}" y1="${avgY.toFixed(1)}" x2="${W - padX}" y2="${avgY.toFixed(1)}" stroke="#cbd5e1" stroke-dasharray="3 3" stroke-width="1" />
        ${areaPath ? `<path d="${areaPath}" fill="url(#hudSpeedFill)" />` : ''}
        ${cacheLine ? `<path d="${cacheLine}" fill="none" stroke="#22c55e" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />` : ''}
        ${lastCache ? `<circle cx="${lastCache[0].toFixed(1)}" cy="${lastCache[1].toFixed(1)}" r="2.6" fill="#22c55e" />` : ''}
        <path d="${speedLine}" fill="none" stroke="#8b5cf6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="${lastPt[0].toFixed(1)}" cy="${lastPt[1].toFixed(1)}" r="3" fill="#8b5cf6" stroke="#ffffff" stroke-width="1.2" />
      </svg>
    `;
  }

  function renderHudStats() {
    const s = state.currentSession;
    if (!s || !s.stats) {
      el.hudStatsContent.innerHTML = '<div class="muted" style="font-size:12px;">打开任意对话即可查看当前会话统计</div>';
      return;
    }
    const st = s.stats;
    const recent = st.recentTurns || [];
    const avgLabel = st.avgTokPerSec > 0 ? `${st.avgTokPerSec} tok/s` : '—';
    const peakLabel = st.peakTokPerSec > 0 ? `${st.peakTokPerSec} tok/s` : '—';
    const lastLabel = st.lastTokPerSec > 0 ? `${st.lastTokPerSec} tok/s` : '—';
    const cacheLabel = typeof st.cacheHitPct === 'number' ? `${st.cacheHitPct}%` : '—';
    const costLabel = st.totalCostUsd > 0 ? `$${st.totalCostUsd.toFixed(2)}` : '$0.00';
    const tokenLabel = st.totalTokens > 0 ? formatTokensCompact(st.totalTokens) : '—';
    const chartHeader = recent.length
      ? `近期吞吐与缓存 · 近 ${recent.length} 次 · 均值 ${st.avgTokPerSec} tok/s`
      : '近期吞吐与缓存';

    el.hudStatsContent.innerHTML = `
      <div class="hud-kv-row"><span class="hud-kv-label">轮次 / 步数</span><span class="hud-kv-val">${st.turns} / ${st.steps}</span></div>
      <div class="hud-kv-row"><span class="hud-kv-label">实际模型</span><span class="hud-kv-val" title="${window.escapeHtml(st.actualModel)}">${window.escapeHtml(st.actualModel)}</span></div>
      <div class="hud-kv-row"><span class="hud-kv-label">累计 Token</span><span class="hud-kv-val">${window.escapeHtml(tokenLabel)}</span></div>
      <div class="hud-kv-row"><span class="hud-kv-label">API 参考费用</span><span class="hud-kv-val">${window.escapeHtml(costLabel)}</span></div>
      <div class="hud-kv-row"><span class="hud-kv-label">平均速度</span><span class="hud-kv-val">${window.escapeHtml(avgLabel)}</span></div>
      <div class="hud-kv-row"><span class="hud-kv-label">峰值速度</span><span class="hud-kv-val">${window.escapeHtml(peakLabel)}</span></div>
      <div class="hud-kv-row"><span class="hud-kv-label">最近速度</span><span class="hud-kv-val">${window.escapeHtml(lastLabel)}</span></div>

      <div class="hud-chart-box">
        <div class="hud-chart-title">${window.escapeHtml(chartHeader)}</div>
        ${buildSparklineSvg(recent)}
        <div class="hud-chart-legend">
          <span class="hud-legend-item"><span class="hud-legend-bar" style="background:#8b5cf6"></span>速度 (tok/s)</span>
          <span class="hud-legend-item"><span class="hud-legend-bar" style="background:#22c55e"></span>缓存命中率 (%)</span>
        </div>
        <div class="hud-chart-foot">
          <span>输出 ${window.escapeHtml(formatTokensCompact(st.lastOutputTokens))} &nbsp; TTFT ${window.escapeHtml(formatTtft(st.lastTtftMs))}</span>
          <span class="hud-stream-tag">流式</span>
        </div>
      </div>

      <div class="hud-kv-row"><span class="hud-kv-label">缓存命中</span><span class="hud-kv-val">${window.escapeHtml(cacheLabel)}</span></div>
      <hr class="hud-divider" />
      <div class="hud-kv-row"><span class="hud-kv-label">模型用时</span><span class="hud-kv-val">${window.escapeHtml(formatDurationCn(st.modelTimeMs))}</span></div>
      <div class="hud-kv-row"><span class="hud-kv-label">工具用时</span><span class="hud-kv-val">${window.escapeHtml(formatDurationCn(st.toolTimeMs))}</span></div>
      <div class="hud-kv-row"><span class="hud-kv-label">首 Token 延迟</span><span class="hud-kv-val">${window.escapeHtml(formatTtft(st.avgTtftMs || st.lastTtftMs))}</span></div>
    `;
  }

  async function refreshHudStats() {
    if (!state.currentSessionId) {
      renderHudStats();
      return;
    }
    try {
      const cwd = state.currentSession?.cwd || '';
      const q = cwd ? `?cwd=${encodeURIComponent(cwd)}` : '';
      const data = await api(`/api/sessions/${encodeURIComponent(state.currentSessionId)}/stats${q}`);
      if (state.currentSession && data.stats) {
        state.currentSession.stats = data.stats;
        renderHudStats();
        updateHudPillText();
      }
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function makeDraggable(targetEl, handleEl, onTapIfNoDrag) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    handleEl.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      const rect = targetEl.getBoundingClientRect();
      origLeft = rect.left;
      origTop = rect.top;
      targetEl.classList.add('dragging');
      try { handleEl.setPointerCapture(e.pointerId); } catch {}
    });

    handleEl.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
      if (!moved) return;
      const pad = 8;
      const maxX = Math.max(pad, window.innerWidth - targetEl.offsetWidth - pad);
      const maxY = Math.max(pad, window.innerHeight - targetEl.offsetHeight - pad);
      const nx = Math.min(Math.max(pad, origLeft + dx), maxX);
      const ny = Math.min(Math.max(pad, origTop + dy), maxY);
      targetEl.style.left = `${nx}px`;
      targetEl.style.top = `${ny}px`;
      targetEl.style.right = 'auto';
      state.hud.dock = 'free';
      state.hud.x = Math.round(nx);
      state.hud.y = Math.round(ny);
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      targetEl.classList.remove('dragging');
      try { handleEl.releasePointerCapture(e.pointerId); } catch {}
      if (moved) {
        saveHudState(state.hud);
      } else if (typeof onTapIfNoDrag === 'function') {
        onTapIfNoDrag();
      }
    };

    handleEl.addEventListener('pointerup', endDrag);
    handleEl.addEventListener('pointercancel', endDrag);
  }

  function initHudWidget() {
    applyHudView();
    renderHudStats();
    refreshHudQuota(false);
    if (state.hudQuotaTimer) clearInterval(state.hudQuotaTimer);
    state.hudQuotaTimer = setInterval(() => {
      if (state.hud.open && !el.appView.classList.contains('hidden')) {
        refreshHudQuota(false);
      }
    }, 90000);
  }

  function autoResizeTextarea() {
    if (!el.promptInput.value) {
      el.promptInput.style.height = '';
      return;
    }
    el.promptInput.style.height = 'auto';
    el.promptInput.style.height = Math.min(el.promptInput.scrollHeight, 180) + 'px';
  }

  function openMobileSidebar() {
    el.sidebar.classList.add('open');
    el.sidebarBackdrop.classList.remove('hidden');
  }

  function closeMobileSidebar() {
    el.sidebar.classList.remove('open');
    el.sidebarBackdrop.classList.add('hidden');
  }

  // Event bindings
  el.authRecheckBtn.addEventListener('click', init);
  el.authLoginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.authError.classList.add('hidden');
    el.authSubmitBtn.disabled = true;
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ password: el.authPasswordInput.value }),
      });
      el.authPasswordInput.value = '';
      await showAppView();
    } catch (err) {
      el.authError.textContent = err.message;
      el.authError.classList.remove('hidden');
    } finally {
      el.authSubmitBtn.disabled = false;
    }
  });

  el.logoutBtn.addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST', body: '{}' });
    } catch {
      // ignore
    }
    state.currentSessionId = null;
    state.currentSession = null;
    showAuthView(true);
  });

  el.newProjectBtn.addEventListener('click', openNewProjectModal);
  el.emptyNewProjectBtn.addEventListener('click', openNewProjectModal);
  el.newSessionBtn.addEventListener('click', () => createNewSession());
  el.refreshSessionsBtn.addEventListener('click', () => Promise.all([loadWorkspaces(), loadSessions()]));
  el.sessionSearchInput.addEventListener('focus', () => {
    el.sessionSearchInput.removeAttribute('readonly');
  });
  el.sessionSearchInput.addEventListener('pointerdown', () => {
    el.sessionSearchInput.removeAttribute('readonly');
  });
  el.sessionSearchInput.addEventListener('input', () => {
    state.sessionSearch = el.sessionSearchInput.value;
    renderSessionsList();
  });

  el.sessionsList.addEventListener('click', async (e) => {
    const newChatBtn = e.target.closest('button[data-project-new-chat]');
    if (newChatBtn) {
      e.stopPropagation();
      const targetPath = newChatBtn.dataset.projectNewChat;
      if (targetPath) createNewSession(targetPath);
      return;
    }

    const delProjBtn = e.target.closest('button[data-project-del-name]');
    if (delProjBtn) {
      e.stopPropagation();
      const name = delProjBtn.dataset.projectDelName;
      if (!name) return;
      if (!window.confirm(`确定要删除项目文件夹「${name}」吗？（删除后不可恢复，已有历史对话记录仍保留在列表中）`)) {
        return;
      }
      delProjBtn.disabled = true;
      try {
        const res = await fetch(`${BASE}/api/projects/${encodeURIComponent(name)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
        });
        let data = {};
        try { data = await res.json(); } catch {}
        if (res.status === 401) {
          showAuthView(data.configured !== false);
          return;
        }
        if (res.status === 409 && data.nonEmpty) {
          const typed = window.prompt(
            `⚠️ 项目「${name}」不是空文件夹（包含 ${data.itemCount} 个文件或子目录）！\n如果确定要永久删除整个文件夹及其全部内容，请手动输入项目名称「${name}」进行确认：`,
            ''
          );
          if (typed === null) {
            delProjBtn.disabled = false;
            return;
          }
          if (typed.trim() !== name) {
            showToast('输入的项目名称不一致，已取消删除。', true);
            delProjBtn.disabled = false;
            return;
          }
          const forceData = await api(`/api/projects/${encodeURIComponent(name)}?force=1`, { method: 'DELETE' });
          state.workspaces = forceData.workspaces || state.workspaces;
          if (state.recentProjectPath === forceData.path) state.recentProjectPath = '';
          renderWorkspaceOptions();
          renderSessionsList();
          showToast(`已永久删除项目文件夹：${name}`);
          return;
        }
        if (!res.ok) {
          throw new Error(data.error || `删除失败 (${res.status})`);
        }
        state.workspaces = data.workspaces || state.workspaces;
        if (state.recentProjectPath === data.path) state.recentProjectPath = '';
        renderWorkspaceOptions();
        renderSessionsList();
        showToast(`已删除项目文件夹：${name}`);
      } catch (err) {
        delProjBtn.disabled = false;
        showToast(err.message, true);
      }
      return;
    }

    const toggleBtn = e.target.closest('button[data-project-toggle]');
    if (toggleBtn) {
      e.stopPropagation();
      const key = toggleBtn.dataset.projectToggle;
      if (state.collapsedProjects.has(key)) state.collapsedProjects.delete(key);
      else state.collapsedProjects.add(key);
      saveCollapsedProjects(state.collapsedProjects);
      renderSessionsList();
      return;
    }
    const pinBtn = e.target.closest('button[data-sess-pin]');
    if (pinBtn) {
      e.stopPropagation();
      const sid = pinBtn.dataset.sessPin;
      const target = state.sessions.find((x) => x.sessionId === sid);
      if (!target) return;
      const nextPinned = !target.pinned;
      try {
        await api(`/api/sessions/${encodeURIComponent(sid)}/meta`, {
          method: 'POST',
          body: JSON.stringify({ pinned: nextPinned }),
        });
        target.pinned = nextPinned;
        if (state.currentSession && state.currentSession.sessionId === sid) {
          state.currentSession.pinned = nextPinned;
        }
        state.sessions.sort((a, b) => {
          if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
          return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
        });
        renderSessionsList();
        showToast(nextPinned ? '已置顶对话' : '已取消置顶');
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    const renameBtn = e.target.closest('button[data-sess-rename]');
    if (renameBtn) {
      e.stopPropagation();
      const sid = renameBtn.dataset.sessRename;
      const target = state.sessions.find((x) => x.sessionId === sid);
      if (!target) return;
      const curName = target.customTitle || target.title || '';
      const input = window.prompt('请输入新的对话备注名（留空可恢复默认标题）：', curName);
      if (input === null) return;
      try {
        const res = await api(`/api/sessions/${encodeURIComponent(sid)}/meta`, {
          method: 'POST',
          body: JSON.stringify({ customTitle: input.trim() }),
        });
        target.customTitle = res.meta?.customTitle || '';
        if (state.currentSession && state.currentSession.sessionId === sid) {
          state.currentSession.customTitle = target.customTitle;
          el.currentTitle.textContent = getSessionDisplayTitle(state.currentSession);
        }
        renderSessionsList();
        showToast('对话名称已更新');
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    const delBtn = e.target.closest('button[data-sess-del]');
    if (delBtn) {
      e.stopPropagation();
      const sid = delBtn.dataset.sessDel;
      const target = state.sessions.find((x) => x.sessionId === sid);
      const label = getSessionDisplayTitle(target);
      if (!window.confirm(`确定要永久删除对话「${label}」吗？此操作不可撤销。`)) return;
      delBtn.disabled = true;
      try {
        await api(`/api/sessions/${encodeURIComponent(sid)}`, { method: 'DELETE' });
        state.sessions = state.sessions.filter((x) => x.sessionId !== sid);
        if (state.currentSessionId === sid) {
          state.currentSessionId = null;
          state.currentSession = null;
          renderCurrentSession(false);
        }
        renderSessionsList();
        showToast(`已删除对话：${label}`);
      } catch (err) {
        delBtn.disabled = false;
        showToast(err.message, true);
      }
      return;
    }

    const item = e.target.closest('.session-item');
    if (!item) return;
    const sid = item.dataset.sessionId;
    const cwd = item.dataset.cwd;
    if (sid) selectSession(sid, cwd);
  });

  el.modelSelect.addEventListener('change', () => changeConfig('model', el.modelSelect.value));
  el.topbarOrchBtn.addEventListener('click', () => openSettingsModal('models'));
  el.thoughtSelect.addEventListener('change', () => changeConfig('thought_level', el.thoughtSelect.value));
  el.modeSelect.addEventListener('change', () => changeConfig('mode', el.modeSelect.value));

  el.autoApproveToggle.addEventListener('change', async () => {
    if (!state.currentSessionId) return;
    const enabled = el.autoApproveToggle.checked;
    try {
      await api(`/api/sessions/${encodeURIComponent(state.currentSessionId)}/auto-approve`, {
        method: 'POST',
        body: JSON.stringify({ enabled, cwd: state.currentSession?.cwd || '' }),
      });
      if (state.currentSession) state.currentSession.autoApprove = enabled;
      showToast(enabled ? '已开启全自动允许（本对话生效）' : '已关闭全自动允许，恢复确认弹窗');
    } catch (err) {
      el.autoApproveToggle.checked = !enabled;
      showToast(err.message, true);
    }
  });

  el.permissionArea.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-perm-req]');
    if (!btn || !state.currentSessionId) return;
    const requestId = btn.dataset.permReq;
    const cancelled = btn.dataset.permCancel === '1';
    const optionId = btn.dataset.permOpt || '';
    try {
      await api(`/api/sessions/${encodeURIComponent(state.currentSessionId)}/permission`, {
        method: 'POST',
        body: JSON.stringify({ requestId, optionId, cancelled }),
      });
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el.messagesList.addEventListener('click', (e) => {
    const msgImg = e.target.closest('img[data-msg-img-url]');
    if (msgImg) {
      openPreviewModal(msgImg.dataset.msgImgName || '图片预览', msgImg.dataset.msgImgUrl);
      return;
    }
    const btn = e.target.closest('.copy-code-btn');
    if (!btn) return;
    const code = btn.closest('.code-block')?.querySelector('code')?.textContent || '';
    if (!code) return;
    navigator.clipboard?.writeText(code).then(
      () => {
        const old = btn.textContent;
        btn.textContent = '已复制';
        setTimeout(() => { btn.textContent = old; }, 1500);
      },
      () => showToast('复制失败，请手动选中复制', true)
    );
  });

  el.composerAttachments.addEventListener('click', (e) => {
    const rmBtn = e.target.closest('button[data-att-remove]');
    if (rmBtn) {
      const id = rmBtn.dataset.attRemove;
      state.pendingAttachments = state.pendingAttachments.filter((a) => a.id !== id);
      renderComposerAttachments();
      return;
    }
    const thumb = e.target.closest('img[data-att-preview-url]');
    if (thumb) {
      openPreviewModal(thumb.dataset.attPreviewName || '图片预览', thumb.dataset.attPreviewUrl);
    }
  });

  el.promptInput.addEventListener('input', autoResizeTextarea);
  el.promptInput.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items || !state.currentSession) return;
    const imageFiles = [];
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) {
          const ext = (f.type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
          const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
          const named = new File([f], f.name && f.name !== 'image.png' ? f.name : `screenshot-${stamp}.${ext}`, { type: f.type });
          imageFiles.push(named);
        }
      }
    }
    if (imageFiles.length) {
      e.preventDefault();
      handleChatFilesUpload(imageFiles);
    }
  });
  el.promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendPrompt();
    }
  });
  el.chatUploadBtn.addEventListener('click', () => {
    el.chatFileInput.value = '';
    el.chatFileInput.click();
  });
  el.chatFileInput.addEventListener('change', () => {
    if (el.chatFileInput.files?.length) {
      handleChatFilesUpload(el.chatFileInput.files);
    }
  });
  el.sendBtn.addEventListener('click', sendPrompt);
  el.stopBtn.addEventListener('click', stopTurn);

  function applyTopbarCompact(compact, persist = false) {
    state.topbarCompact = Boolean(compact);
    if (persist) saveTopbarCompact(state.topbarCompact);
    if (state.topbarCompact) closeAppearancePopover();
    if (el.topbar) {
      el.topbar.classList.toggle('topbar-compact', state.topbarCompact);
    }
    if (el.topbarToggleBtn) {
      el.topbarToggleBtn.setAttribute('aria-expanded', state.topbarCompact ? 'false' : 'true');
      el.topbarToggleBtn.textContent = state.topbarCompact ? '▼ 展开' : '▲ 收起';
      el.topbarToggleBtn.title = state.topbarCompact ? '展开顶部工具栏' : '收起顶部工具栏为一行';
    }
  }

  el.mobileMenuBtn.addEventListener('click', openMobileSidebar);
  el.sidebarBackdrop.addEventListener('click', closeMobileSidebar);
  if (el.topbarToggleBtn) {
    el.topbarToggleBtn.addEventListener('click', () => {
      applyTopbarCompact(!state.topbarCompact, true);
    });
  }

  el.openUsageBtn.addEventListener('click', () => openUsageModal(false));
  el.topbarFilesBtn.addEventListener('click', () => openFilesModal('uploads'));
  el.topbarHudBtn.addEventListener('click', () => {
    if (!state.hud.open) {
      state.hud.open = true;
      state.hud.minimized = false;
    } else if (state.hud.minimized) {
      state.hud.minimized = false;
    } else {
      state.hud.minimized = true;
    }
    saveHudState(state.hud);
    applyHudView();
    if (state.hud.open && !state.hud.minimized) {
      if (state.hud.tab === 'quota') refreshHudQuota(false);
      else renderHudStats();
    }
  });
  el.hudTabQuota.addEventListener('click', () => {
    state.hud.tab = 'quota';
    saveHudState(state.hud);
    applyHudView();
    refreshHudQuota(false);
  });
  el.hudTabStats.addEventListener('click', () => {
    state.hud.tab = 'stats';
    saveHudState(state.hud);
    applyHudView();
    renderHudStats();
  });
  el.hudDockLeftBtn.addEventListener('click', () => {
    state.hud.dock = 'left';
    state.hud.x = 12;
    saveHudState(state.hud);
    clampHudPosition();
  });
  el.hudDockRightBtn.addEventListener('click', () => {
    state.hud.dock = 'right';
    state.hud.x = null;
    saveHudState(state.hud);
    clampHudPosition();
  });
  el.hudMinBtn.addEventListener('click', () => {
    state.hud.minimized = true;
    saveHudState(state.hud);
    applyHudView();
  });
  el.hudCloseBtn.addEventListener('click', () => {
    state.hud.open = false;
    saveHudState(state.hud);
    applyHudView();
  });
  el.hudQuotaRefreshBtn.addEventListener('click', () => refreshHudQuota(true));
  el.hudStatsRefreshBtn.addEventListener('click', refreshHudStats);

  makeDraggable(el.hudWidget, el.hudDragHandle, null);
  makeDraggable(el.hudPill, el.hudPill, () => {
    state.hud.minimized = false;
    saveHudState(state.hud);
    applyHudView();
    if (state.hud.tab === 'quota') refreshHudQuota(false);
    else renderHudStats();
  });
  window.addEventListener('resize', () => {
    if (!el.appView.classList.contains('hidden')) clampHudPosition();
    if (el.appearancePopover && !el.appearancePopover.classList.contains('hidden')) {
      positionAppearancePopover();
    }
  });
  el.emptyFilesBtn.addEventListener('click', () => openFilesModal('uploads'));
  el.topbarUsageBtn.addEventListener('click', () => openUsageModal(false));
  el.topbarThemeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleAppearancePopover();
  });
  if (el.closeAppearancePopBtn) {
    el.closeAppearancePopBtn.addEventListener('click', closeAppearancePopover);
  }
  const onSkinGridClick = (e) => {
    const card = e.target.closest('.skin-card[data-skin-id]');
    if (!card) return;
    applySkin(card.dataset.skinId, true);
  };
  if (el.popSkinGrid) el.popSkinGrid.addEventListener('click', onSkinGridClick);
  if (el.settingsSkinGrid) el.settingsSkinGrid.addEventListener('click', onSkinGridClick);

  document.addEventListener('click', (e) => {
    if (!el.appearancePopover || el.appearancePopover.classList.contains('hidden')) return;
    if (el.appearancePopover.contains(e.target) || el.topbarThemeBtn.contains(e.target)) return;
    closeAppearancePopover();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && el.appearancePopover && !el.appearancePopover.classList.contains('hidden')) {
      closeAppearancePopover();
    }
  });

  el.themeLightBtn.addEventListener('click', () => applyTheme('light', true));
  el.themeDarkBtn.addEventListener('click', () => applyTheme('dark', true));
  el.themeAutoBtn.addEventListener('click', () => applyTheme('auto', true));
  if (el.popThemeLightBtn) el.popThemeLightBtn.addEventListener('click', () => applyTheme('light', true));
  if (el.popThemeDarkBtn) el.popThemeDarkBtn.addEventListener('click', () => applyTheme('dark', true));
  if (el.popThemeAutoBtn) el.popThemeAutoBtn.addEventListener('click', () => applyTheme('auto', true));
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemThemeChange = () => {
      if (state.themePref === 'auto') applyTheme('auto', false);
    };
    if (mq.addEventListener) mq.addEventListener('change', onSystemThemeChange);
    else if (mq.addListener) mq.addListener(onSystemThemeChange);
  }
  el.emptyUsageBtn.addEventListener('click', () => openUsageModal(false));
  el.topbarSettingsBtn.addEventListener('click', () => openSettingsModal('status'));
  el.emptySettingsBtn.addEventListener('click', () => openSettingsModal('status'));
  el.exportSessionBtn.addEventListener('click', openExportModal);
  el.emptyNewBtn.addEventListener('click', () => createNewSession());
  el.emptyHistoryBtn.addEventListener('click', () => {
    if (window.innerWidth <= 680) {
      openMobileSidebar();
    }
    loadSessions();
  });
  el.refreshUsageBtn.addEventListener('click', () => openUsageModal(true));
  el.closeUsageBtn.addEventListener('click', () => el.usageModal.classList.add('hidden'));
  el.closeUsageBtn2.addEventListener('click', () => el.usageModal.classList.add('hidden'));
  el.usageModal.addEventListener('click', (e) => {
    if (e.target === el.usageModal) el.usageModal.classList.add('hidden');
  });

  // Files modal bindings
  el.closeFilesBtn.addEventListener('click', closeFilesModal);
  el.closeFilesBtn2.addEventListener('click', closeFilesModal);
  el.filesModal.addEventListener('click', (e) => {
    if (e.target === el.filesModal) closeFilesModal();
  });
  el.tabUploadsBtn.addEventListener('click', () => switchFilesTab('uploads'));
  el.tabExportsBtn.addEventListener('click', () => switchFilesTab('exports'));
  el.tabGdriveBtn.addEventListener('click', () => switchFilesTab('gdrive'));
  el.tabWorkspaceBtn.addEventListener('click', () => switchFilesTab('workspace'));
  el.refreshUploadsBtn.addEventListener('click', loadUploads);
  el.refreshExportsBtn.addEventListener('click', loadExports);
  el.refreshBrowseBtn.addEventListener('click', () => loadBrowseDir(state.browseRoot, state.browseSub));
  el.browseInsertDirBtn.addEventListener('click', () => {
    if (!state.browseDisplayPath) return;
    insertPathToComposer(state.browseDisplayPath, { isDir: true });
    closeFilesModal();
  });
  el.browseBreadcrumbs.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-crumb-sub]');
    if (!btn) return;
    loadBrowseDir(state.browseRoot, btn.dataset.crumbSub || '');
  });
  el.filesModal.addEventListener('change', (e) => {
    if (e.target === filesChkAllEl) {
      const checked = filesChkAllEl.checked;
      selectedZipKeys.clear();
      if (checked) currentZipItems.forEach((x) => selectedZipKeys.add(x.key));
      el.filesModal.querySelectorAll('.webos-zip-chk').forEach((c) => {
        c.checked = checked;
        c.closest('.file-row')?.classList.toggle('zip-selected', checked);
      });
      updateWebosZipBar();
      return;
    }
    if (e.target.classList?.contains('webos-zip-chk')) {
      const key = e.target.dataset.zipKey;
      if (e.target.checked) selectedZipKeys.add(key);
      else selectedZipKeys.delete(key);
      e.target.closest('.file-row')?.classList.toggle('zip-selected', e.target.checked);
      updateWebosZipBar();
    }
  });
  if (filesZipBtnEl) {
    filesZipBtnEl.addEventListener('click', triggerWebosZipDownload);
  }

  el.browseList.addEventListener('click', (e) => {
    if (e.target.closest('.webos-zip-chk')) return;
    const insertBtn = e.target.closest('button[data-browse-insert]');
    if (insertBtn) {
      e.stopPropagation();
      insertPathToComposer(insertBtn.dataset.browseInsert);
      closeFilesModal();
      return;
    }
    const copyBtn = e.target.closest('button[data-browse-copy]');
    if (copyBtn) {
      e.stopPropagation();
      const p = copyBtn.dataset.browseCopy;
      navigator.clipboard?.writeText(p).then(
        () => showToast(`已复制路径：${p}`),
        () => showToast('复制失败', true)
      );
      return;
    }
    const previewBtn = e.target.closest('button[data-browse-preview]');
    if (previewBtn) {
      e.stopPropagation();
      const url = previewBtn.dataset.browsePreview;
      const name = previewBtn.dataset.browseName;
      if (previewBtn.dataset.browseIsImg === '1') {
        openPreviewModal(name, url);
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    const openBtn = e.target.closest('button[data-browse-open]');
    if (openBtn) {
      e.stopPropagation();
      loadBrowseDir(state.browseRoot, openBtn.dataset.browseOpen || '');
      return;
    }
    const dirRow = e.target.closest('.dir-row[data-browse-dir]');
    if (dirRow) {
      loadBrowseDir(state.browseRoot, dirRow.dataset.browseDir || '');
    }
  });

  el.uploadDropzone.addEventListener('click', () => {
    el.modalFileInput.value = '';
    el.modalFileInput.click();
  });
  el.modalFileInput.addEventListener('change', () => {
    if (el.modalFileInput.files?.length) {
      handleModalFilesUpload(el.modalFileInput.files);
    }
  });
  el.uploadDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.uploadDropzone.classList.add('dragover');
  });
  el.uploadDropzone.addEventListener('dragleave', () => {
    el.uploadDropzone.classList.remove('dragover');
  });
  el.uploadDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    el.uploadDropzone.classList.remove('dragover');
    if (e.dataTransfer?.files?.length) {
      handleModalFilesUpload(e.dataTransfer.files);
    }
  });

  el.uploadsList.addEventListener('click', async (e) => {
    const insertBtn = e.target.closest('button[data-upload-insert]');
    if (insertBtn) {
      const p = insertBtn.dataset.uploadInsert;
      insertPathToComposer(p);
      closeFilesModal();
      return;
    }
    const copyBtn = e.target.closest('button[data-upload-copy]');
    if (copyBtn) {
      const p = copyBtn.dataset.uploadCopy;
      navigator.clipboard?.writeText(p).then(
        () => showToast(`已复制路径：${p}`),
        () => showToast('复制失败', true)
      );
      return;
    }
    const previewBtn = e.target.closest('button[data-upload-preview]');
    if (previewBtn) {
      const url = previewBtn.dataset.uploadPreview;
      const name = previewBtn.dataset.uploadName;
      if (previewBtn.dataset.uploadIsImg === '1') {
        openPreviewModal(name, url);
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    const delBtn = e.target.closest('button[data-upload-del]');
    if (delBtn) {
      const name = delBtn.dataset.uploadDel;
      if (!window.confirm(`确定要永久删除文件「${name}」吗？`)) return;
      delBtn.disabled = true;
      try {
        await api(`/api/uploads/${encodeURIComponent(name)}`, { method: 'DELETE' });
        showToast(`已删除：${name}`);
        await loadUploads();
      } catch (err) {
        showToast(`删除失败：${err.message}`, true);
        delBtn.disabled = false;
      }
    }
  });

  el.exportsList.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('button[data-export-del]');
    if (delBtn) {
      const name = delBtn.dataset.exportDel;
      if (!window.confirm(`确定要永久删除成品文件「${name}」吗？`)) return;
      delBtn.disabled = true;
      try {
        await api(`/api/exports/${encodeURIComponent(name)}`, { method: 'DELETE' });
        showToast(`已删除成品：${name}`);
        await loadExports();
      } catch (err) {
        delBtn.disabled = false;
        showToast(`删除失败：${err.message}`, true);
      }
      return;
    }

    const previewBtn = e.target.closest('button[data-export-preview]');
    if (!previewBtn) return;
    const url = previewBtn.dataset.exportPreview;
    const name = previewBtn.dataset.exportName;
    if (previewBtn.dataset.exportIsImg === '1') {
      openPreviewModal(name, url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  });

  // Export modal bindings
  el.closeExportBtn.addEventListener('click', closeExportModal);
  el.closeExportBtn2.addEventListener('click', closeExportModal);
  el.exportModal.addEventListener('click', (e) => {
    if (e.target === el.exportModal) closeExportModal();
  });
  el.exportDownloadBtn.addEventListener('click', () => {
    if (!state.currentSessionId) return;
    const cwd = state.currentSession?.cwd || '';
    const q = cwd ? `?cwd=${encodeURIComponent(cwd)}` : '';
    window.location.href = `${BASE}/api/sessions/${encodeURIComponent(state.currentSessionId)}/export${q}`;
    closeExportModal();
  });
  el.exportSaveBtn.addEventListener('click', async () => {
    if (!state.currentSessionId) return;
    el.exportSaveBtn.disabled = true;
    el.exportResultMsg.classList.add('hidden');
    try {
      const res = await api(`/api/sessions/${encodeURIComponent(state.currentSessionId)}/export-to-exports`, {
        method: 'POST',
        body: JSON.stringify({ cwd: state.currentSession?.cwd || '' }),
      });
      el.exportResultMsg.classList.remove('error', 'hidden');
      el.exportResultMsg.textContent = `已保存至成品目录：${res.name}（可在「文件管理 → 成品下载」中查看）`;
    } catch (err) {
      el.exportResultMsg.classList.add('error');
      el.exportResultMsg.classList.remove('hidden');
      el.exportResultMsg.textContent = `导出失败：${err.message}`;
    } finally {
      el.exportSaveBtn.disabled = false;
    }
  });

  // Settings modal bindings
  el.closeSettingsBtn.addEventListener('click', closeSettingsModal);
  el.closeSettingsBtn2.addEventListener('click', closeSettingsModal);
  el.settingsModal.addEventListener('click', (e) => {
    if (e.target === el.settingsModal) closeSettingsModal();
  });
  el.tabSysStatusBtn.addEventListener('click', () => switchSettingsTab('status'));
  el.tabSysModelsBtn.addEventListener('click', () => switchSettingsTab('models'));
  el.tabSysRemoteBtn.addEventListener('click', () => switchSettingsTab('remote'));
  el.tabSysPasswdBtn.addEventListener('click', () => switchSettingsTab('passwd'));
  el.tabSysToolsBtn.addEventListener('click', () => switchSettingsTab('tools'));
  el.rcRefreshBtn.addEventListener('click', loadRemoteControlStatus);
  el.rcStartBtn.addEventListener('click', handleStartRemoteControl);
  el.rcStopBtn.addEventListener('click', handleStopRemoteControl);
  el.orchRefreshBtn.addEventListener('click', () => loadOrchestratorSettings(true));
  el.orchPlannerSelect.addEventListener('change', () => syncOrchSlider('planner', 'high'));
  el.orchExecutorSelect.addEventListener('change', () => syncOrchSlider('executor', 'medium'));
  el.orchPlannerSlider.addEventListener('input', () => syncOrchSlider('planner', Number(el.orchPlannerSlider.value)));
  el.orchExecutorSlider.addEventListener('input', () => syncOrchSlider('executor', Number(el.orchExecutorSlider.value)));
  el.paneSysModels.addEventListener('click', (e) => {
    const tickBtn = e.target.closest('button[data-orch-role]');
    if (!tickBtn) return;
    syncOrchSlider(tickBtn.dataset.orchRole, Number(tickBtn.dataset.orchIdx));
  });
  el.orchSaveBtn.addEventListener('click', saveOrchestratorSettings);
  el.apikeySaveBtn.addEventListener('click', handleSaveApiKey);
  el.apikeyClearBtn.addEventListener('click', handleClearApiKey);
  el.providerAccountBtn.addEventListener('click', () => handleSwitchProvider('account'));
  el.providerGeminiBtn.addEventListener('click', () => handleSwitchProvider('gemini'));
  el.refreshSysStatusBtn.addEventListener('click', loadSystemStatus);
  el.toggleShowWebosProject.addEventListener('change', () => {
    state.showSystemProject = el.toggleShowWebosProject.checked;
    try {
      localStorage.setItem('webos_show_system_project', state.showSystemProject ? '1' : '0');
    } catch {}
    renderWorkspaceOptions();
    renderSessionsList();
    showToast(state.showSystemProject ? '已在左侧栏显示 WebOS 控制台源码目录' : '已隐藏 WebOS 控制台源码目录');
  });
  el.refreshSysToolsBtn.addEventListener('click', () => loadSystemTools(true));
  el.changePasswdForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.changePasswdMsg.classList.add('hidden');
    el.changePasswdMsg.className = 'hidden';
    const cur = el.curPasswdInput.value;
    const nw = el.newPasswdInput.value;
    const cf = el.confirmPasswdInput.value;
    if (nw.length < 6) {
      el.changePasswdMsg.className = 'export-result-msg error';
      el.changePasswdMsg.textContent = '新密码长度至少需要 6 位。';
      return;
    }
    if (nw !== cf) {
      el.changePasswdMsg.className = 'export-result-msg error';
      el.changePasswdMsg.textContent = '两次输入的新密码不一致。';
      return;
    }
    el.changePasswdSubmit.disabled = true;
    try {
      await api('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: cur, newPassword: nw }),
      });
      el.curPasswdInput.value = '';
      el.newPasswdInput.value = '';
      el.confirmPasswdInput.value = '';
      el.changePasswdMsg.className = 'export-result-msg';
      el.changePasswdMsg.textContent = '密码修改成功！当前登录状态已自动续期。';
      showToast('WebOS 登录密码已更新');
    } catch (err) {
      el.changePasswdMsg.className = 'export-result-msg error';
      el.changePasswdMsg.textContent = err.message;
    } finally {
      el.changePasswdSubmit.disabled = false;
    }
  });

  el.closePreviewBtn.addEventListener('click', closePreviewModal);
  el.closePreviewBtn2.addEventListener('click', closePreviewModal);
  el.previewModal.addEventListener('click', (e) => {
    if (e.target === el.previewModal) closePreviewModal();
  });

  // New project modal bindings
  el.closeNewProjectBtn.addEventListener('click', closeNewProjectModal);
  el.closeNewProjectBtn2.addEventListener('click', closeNewProjectModal);
  el.newProjectModal.addEventListener('click', (e) => {
    if (e.target === el.newProjectModal) closeNewProjectModal();
  });
  el.newProjectNameInput.addEventListener('input', () => {
    const v = el.newProjectNameInput.value.trim();
    const wsRoot = state.uiConfig?.workspaceRoot || state.defaultCwd || '~/workspace';
    el.newProjectPathPreview.textContent = v ? `${wsRoot}/${v}` : `${wsRoot}/…`;
  });
  el.newProjectForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.newProjectError.classList.add('hidden');
    const name = el.newProjectNameInput.value.trim();
    if (!name) return;
    el.newProjectSubmit.disabled = true;
    try {
      const res = await api('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      state.workspaces = res.workspaces || state.workspaces;
      state.recentProjectPath = res.project?.path || '';
      if (state.recentProjectPath) {
        state.collapsedProjects.delete(state.recentProjectPath);
        saveCollapsedProjects(state.collapsedProjects);
      }
      renderWorkspaceOptions(state.recentProjectPath);
      renderSessionsList();
      closeNewProjectModal();
      showToast(`已创建项目：${res.project?.name || name}`);
      if (el.newProjectAutoChat.checked && res.project?.path) {
        await createNewSession(res.project.path);
      }
    } catch (err) {
      el.newProjectError.textContent = err.message;
      el.newProjectError.classList.remove('hidden');
    } finally {
      el.newProjectSubmit.disabled = false;
    }
  });

  async function init() {
    try {
      const status = await api('/api/auth/status');
      if (!status.configured) {
        showAuthView(false);
      } else if (!status.authenticated) {
        showAuthView(true);
      } else {
        await showAppView();
      }
    } catch {
      showAuthView(false);
    }
  }

  // PWA Service Worker & install-to-home-screen support
  let deferredInstallPrompt = null;

  function isStandalonePwa() {
    return (
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
  }

  function syncPwaInstallUi() {
    const installed = isStandalonePwa();
    const canPrompt = !installed && Boolean(deferredInstallPrompt);
    if (el.topbarInstallBtn) {
      el.topbarInstallBtn.classList.toggle('hidden', !canPrompt);
    }
    if (el.pwaInstallBtn) {
      el.pwaInstallBtn.classList.toggle('hidden', !canPrompt);
    }
    if (el.pwaStatusBadge && el.pwaStatusDesc) {
      if (installed) {
        el.pwaStatusBadge.textContent = '已作为独立应用运行';
        el.pwaStatusBadge.className = 'svc-badge ok';
        el.pwaStatusDesc.textContent = '当前正以桌面独立应用模式运行，无浏览器地址栏干扰。';
      } else if (canPrompt) {
        el.pwaStatusBadge.textContent = '可一键安装';
        el.pwaStatusBadge.className = 'svc-badge ok';
        el.pwaStatusDesc.textContent = '点击右侧「📲 安装到桌面」即可将 WebOS 添加到手机或电脑桌面，像原生 App 一样独立打开。';
      } else {
        el.pwaStatusBadge.textContent = '支持桌面安装';
        el.pwaStatusBadge.className = 'svc-badge ok';
        el.pwaStatusDesc.textContent = '在手机版 Edge / Chrome 中点底部菜单「≡」→「添加到手机 / 安装应用」即可放到桌面（iOS Safari 点分享按钮 →「添加到主屏幕」）。';
      }
    }
  }

  async function triggerPwaInstall() {
    if (!deferredInstallPrompt) {
      showToast('请点击浏览器菜单中的「添加到手机 / 安装应用」进行安装');
      return;
    }
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    syncPwaInstallUi();
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice?.outcome === 'accepted') {
        showToast('正在安装 WebOS 到桌面…');
      }
    } catch {
      // ignore user dismissal or browser error
    }
  }

  if (el.topbarInstallBtn) el.topbarInstallBtn.addEventListener('click', triggerPwaInstall);
  if (el.pwaInstallBtn) el.pwaInstallBtn.addEventListener('click', triggerPwaInstall);

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    syncPwaInstallUi();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    syncPwaInstallUi();
    showToast('已安装到桌面，可直接从主屏幕打开 WebOS');
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
        // Non-fatal: e.g. self-signed certificate or unsupported browser mode
      });
    });
  }

  renderSkinPickers();
  applyTheme(state.themePref, false);
  applySkin(state.skinPref, false);
  applyTopbarCompact(state.topbarCompact, false);
  syncPwaInstallUi();
  init();
})();
