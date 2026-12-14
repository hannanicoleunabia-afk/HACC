/* ==========================================================================
   1. INTEGER CENTAVO ARITHMETIC ENGINE
   ========================================================================== */
const MoneyEngine = {
  toCentavos(pesoInput) {
    const num = Number(pesoInput);
    if (!Number.isFinite(num)) return NaN;
    return Math.round(num * 100);
  },

  formatPHP(centavos, masked = false) {
    if (masked) return '₱••••••';
    const sign = centavos < 0 ? '-' : '';
    const abs = Math.abs(centavos);
    const pesos = Math.floor(abs / 100);
    const cents = String(abs % 100).padStart(2, '0');
    return `${sign}₱${pesos.toLocaleString('en-PH')}.${cents}`;
  },

  generateRefId() {
    const stamp = Date.now().toString(36).toUpperCase().slice(-5);
    const rand = Math.floor(1000 + Math.random() * 9000);
    return `VP-${stamp}-${rand}`;
  }
};

/* ==========================================================================
   2. STATE & ATOMIC LEDGER STORE
   ========================================================================== */
const STORAGE_KEY = 'vaultpay_state_v1';

const DIRECTORY_PEERS = [
  { walletId: 'VP-9920-4410', handle: '@maya.santos', email: 'maya@vaultpay.ph', name: 'Maya Santos' },
  { walletId: 'VP-5510-3188', handle: '@liam.reyes', email: 'liam@vaultpay.ph', name: 'Liam Reyes' },
  { walletId: 'VP-7731-8802', handle: '@sofia.cruz', email: 'sofia@vaultpay.ph', name: 'Sofia Cruz' }
];

const VaultStore = {
  state: {
    currentUser: null,
    users: [],
    transactions: [],
    balanceHidden: false,
    theme: 'pink'
  },
  pendingAction: null,
  isProcessing: false,

  init() {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      try {
        this.state = { ...this.state, ...JSON.parse(saved) };
      } catch (_) {
        this.seedDefaultData();
      }
    } else {
      this.seedDefaultData();
    }
    document.documentElement.setAttribute('data-theme', this.state.theme || 'pink');
  },

  seedDefaultData() {
    const demoUser = {
      id: 'usr_demo_01',
      walletId: 'VP-8841-2094',
      name: 'Alex Rivera',
      email: 'alex.rivera@vaultpay.ph',
      handle: '@alex',
      passwordHash: this.hashSecret('Vault123'),
      pinHash: this.hashSecret('1234'),
      kycStatus: 'Verified',
      balanceCentavos: 2485075 // ₱24,850.75
    };

    const now = Date.now();
    this.state.users = [demoUser];
    this.state.transactions = [
      {
        refId: 'VP-89A12-4011',
        userId: demoUser.id,
        type: 'Receive',
        direction: 'credit',
        counterparty: 'Maya Santos (@maya.santos)',
        note: 'Design sprint milestone',
        amountCentavos: 850000,
        feeCentavos: 0,
        netCentavos: 850000,
        status: 'Completed',
        timestamp: now - 3600 * 1000 * 4
      },
      {
        refId: 'VP-89A08-1920',
        userId: demoUser.id,
        type: 'Send',
        direction: 'debit',
        counterparty: 'Liam Reyes (@liam.reyes)',
        note: 'Team lunch split',
        amountCentavos: 64925,
        feeCentavos: 0,
        netCentavos: 64925,
        status: 'Completed',
        timestamp: now - 3600 * 1000 * 26
      },
      {
        refId: 'VP-899F1-7742',
        userId: demoUser.id,
        type: 'Cash In',
        direction: 'credit',
        counterparty: 'BPI Online Banking',
        note: 'Instant wallet top-up',
        amountCentavos: 1700000,
        feeCentavos: 0,
        netCentavos: 1700000,
        status: 'Completed',
        timestamp: now - 3600 * 1000 * 52
      }
    ];
    this.save();
  },

  save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
  },

  hashSecret(raw) {
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  },

  getActiveUser() {
    return this.state.users.find(u => u.id === this.state.currentUser) || null;
  },

  getDailyLimitCentavos(user) {
    return user.kycStatus === 'Verified' ? 5000000 : 500000; // ₱50,000 vs ₱5,000
  },

  getTodayOutgoingCentavos(userId) {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    return this.state.transactions
      .filter(tx =>
        tx.userId === userId &&
        tx.direction === 'debit' &&
        tx.status !== 'Failed' &&
        tx.timestamp >= startOfDay.getTime()
      )
      .reduce((sum, tx) => sum + tx.netCentavos, 0);
  },

  lookupRecipient(query) {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const active = this.getActiveUser();

    const localMatch = this.state.users.find(u =>
      u.id !== active?.id &&
      (u.walletId.toLowerCase() === q || u.email.toLowerCase() === q || u.handle.toLowerCase() === q)
    );
    if (localMatch) {
      return { walletId: localMatch.walletId, handle: localMatch.handle, name: localMatch.name };
    }

    return DIRECTORY_PEERS.find(p =>
      p.walletId.toLowerCase() === q || p.email.toLowerCase() === q || p.handle.toLowerCase() === q
    ) || null;
  },

  commitAtomicTransaction({ type, direction, counterparty, note, amountCentavos, feeCentavos, status = 'Completed' }) {
    const user = this.getActiveUser();
    if (!user) throw new Error('Session expired.');

    const netCentavos = amountCentavos + feeCentavos;

    if (direction === 'debit') {
      if (user.balanceCentavos < netCentavos) {
        throw new Error('Insufficient wallet balance.');
      }
      const dailyCap = this.getDailyLimitCentavos(user);
      const usedToday = this.getTodayOutgoingCentavos(user.id);
      if (usedToday + netCentavos > dailyCap) {
        throw new Error(`Exceeds daily limit of ${MoneyEngine.formatPHP(dailyCap)}.`);
      }
      user.balanceCentavos -= netCentavos;
    } else {
      user.balanceCentavos += amountCentavos;
    }

    const tx = {
      refId: MoneyEngine.generateRefId(),
      userId: user.id,
      type,
      direction,
      counterparty,
      note: note || `${type} transaction`,
      amountCentavos,
      feeCentavos,
      netCentavos,
      status,
      timestamp: Date.now()
    };

    this.state.transactions.unshift(tx);
    this.save();
    return tx;
  }
};

/* ==========================================================================
   3. QR CODE GENERATOR & LIVE/SIMULATED SCANNER
   ========================================================================== */
const QRModule = {
  stream: null,

  renderDeterministicQR(container, text) {
    const size = 21;
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
    }

    let cells = '';
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const isFinder =
          (r < 7 && c < 7) ||
          (r < 7 && c >= size - 7) ||
          (r >= size - 7 && c < 7);

        let dark = false;
        if (isFinder) {
          const lr = r < 7 ? r : r - (size - 7);
          const lc = c < 7 ? c : c - (size - 7);
          dark = lr === 0 || lr === 6 || lc === 0 || lc === 6 || (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4);
        } else {
          const bit = Math.abs(Math.sin((r * 31 + c * 17 + hash) * 0.37));
          dark = bit > 0.48;
        }
        if (dark) {
          cells += `<rect x="${c}" y="${r}" width="1" height="1" fill="#801834" />`;
        }
      }
    }
    container.innerHTML = `<svg viewBox="0 0 ${size} ${size}" width="100%" height="100%" shape-rendering="crispEdges">${cells}</svg>`;
  },

  async startCamera() {
    const video = document.getElementById('qr-video');
    const placeholder = document.getElementById('scanner-placeholder');
    const pill = document.getElementById('camera-status-pill');

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = this.stream;
      await video.play();
      video.classList.remove('hidden');
      placeholder.classList.add('hidden');
      pill.textContent = 'Camera Active';
    } catch (_) {
      pill.textContent = 'Sandbox Fallback';
      UI.toast('Camera blocked in sandbox — use Simulated QR buttons below.');
    }
  },

  stopCamera() {
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
  },

  parsePayload(payload) {
    const parts = payload.split('|');
    if (parts[0] !== 'VPAY' || parts.length < 4) {
      UI.toast('Invalid QR format: Not a recognized VaultPay code.');
      return;
    }
    const [, target, name, amountStr, note] = parts;
    UI.switchView('send');
    document.getElementById('send-recipient').value = target;
    document.getElementById('send-amount').value = amountStr;
    document.getElementById('send-note').value = note || '';
    UI.updateRecipientPreview();
    UI.toast(`QR scanned for ${name} (₱${amountStr})`);
  }
};

/* ==========================================================================
   4. UI CONTROLLERS, 3D CARD PHYSICS & EVENT BINDINGS
   ========================================================================== */
const UI = {
  init() {
    this.bindAmbientPointer();
    this.bindHoloCardTilt();
    this.bindAuthEvents();
    this.bindNavigation();
    this.bindPaymentFlows();
    this.bindModals();

    if (VaultStore.getActiveUser()) {
      this.showApp();
    } else {
      this.showAuth();
    }
  },

  toast(message) {
    const stack = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  },

  bindAmbientPointer() {
    let ticking = false;
    window.addEventListener('pointermove', (e) => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        document.documentElement.style.setProperty('--cursor-x', `${e.clientX}px`);
        document.documentElement.style.setProperty('--cursor-y', `${e.clientY}px`);
        ticking = false;
      });
    }, { passive: true });
  },

  bindHoloCardTilt() {
    const card = document.getElementById('holo-card');
    if (!card) return;
    card.addEventListener('pointermove', (e) => {
      const rect = card.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const rotateY = ((x / rect.width) - 0.5) * 12;
      const rotateX = ((y / rect.height) - 0.5) * -12;
      card.style.setProperty('--mx', `${x}px`);
      card.style.setProperty('--my', `${y}px`);
      card.style.transform = `rotateX(${rotateX}deg) rotateY(${rotateY}deg)`;
    });
    card.addEventListener('pointerleave', () => {
      card.style.transform = 'rotateX(0deg) rotateY(0deg)';
    });
  },

  showAuth() {
    document.getElementById('auth-screen').classList.remove('hidden');
    document.getElementById('app-shell').classList.add('hidden');
  },

  showApp() {
    document.getElementById('auth-screen').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');
    this.refreshDashboard();
  },

  switchView(viewName) {
    if (viewName !== 'scanner') QRModule.stopCamera();

    document.querySelectorAll('.view-section').forEach(sec => sec.classList.add('hidden'));
    const target = document.getElementById(`view-${viewName}`);
    if (target) target.classList.remove('hidden');

    document.querySelectorAll('.nav-item, .m-nav-item').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    if (viewName === 'receive') this.renderReceiveQR();
    if (viewName === 'history') this.renderLedger();
    if (viewName === 'profile') this.renderProfile();
  },

  bindAuthEvents() {
    const tabLogin = document.getElementById('tab-login');
    const tabReg = document.getElementById('tab-register');
    const loginForm = document.getElementById('login-form');
    const regForm = document.getElementById('register-form');

    tabLogin.addEventListener('click', () => {
      tabLogin.classList.add('active');
      tabReg.classList.remove('active');
      loginForm.classList.remove('hidden');
      regForm.classList.add('hidden');
    });

    tabReg.addEventListener('click', () => {
      tabReg.classList.add('active');
      tabLogin.classList.remove('active');
      regForm.classList.remove('hidden');
      loginForm.classList.add('hidden');
    });

    document.getElementById('btn-demo-login').addEventListener('click', () => {
      VaultStore.state.currentUser = 'usr_demo_01';
      VaultStore.save();
      this.showApp();
      this.toast('Signed in as Alex Rivera');
    });

    loginForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const id = document.getElementById('login-identifier').value.trim().toLowerCase();
      const pw = document.getElementById('login-password').value;
      const err = document.getElementById('login-error');

      const user = VaultStore.state.users.find(
        u => (u.email.toLowerCase() === id || u.handle.toLowerCase() === id) &&
             u.passwordHash === VaultStore.hashSecret(pw)
      );

      if (!user) {
        err.textContent = 'Invalid credentials. Try the 1-click Demo Login below.';
        err.classList.remove('hidden');
        return;
      }
      err.classList.add('hidden');
      VaultStore.state.currentUser = user.id;
      VaultStore.save();
      this.showApp();
    });

    regForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('reg-name').value.trim();
      const email = document.getElementById('reg-email').value.trim().toLowerCase();
      const pw = document.getElementById('reg-password').value;
      const pin = document.getElementById('reg-pin').value.trim();
      const err = document.getElementById('register-error');

      if (name.length < 2 || !email.includes('@') || pw.length < 6 || !/^\d{4}$/.test(pin)) {
        err.textContent = 'Enter a valid name, email, 6+ char password, and 4-digit PIN.';
        err.classList.remove('hidden');
        return;
      }

      const newUser = {
        id: `usr_${Date.now()}`,
        walletId: `VP-${Math.floor(1000 + Math.random() * 9000)}-${Math.floor(1000 + Math.random() * 9000)}`,
        name,
        email,
        handle: `@${name.split(' ')[0].toLowerCase()}${Math.floor(10 + Math.random() * 89)}`,
        passwordHash: VaultStore.hashSecret(pw),
        pinHash: VaultStore.hashSecret(pin),
        kycStatus: 'Verified',
        balanceCentavos: 100000 // ₱1,000.00 welcome credit
      };

      VaultStore.state.users.push(newUser);
      VaultStore.state.currentUser = newUser.id;
      VaultStore.commitAtomicTransaction({
        type: 'Cash In',
        direction: 'credit',
        counterparty: 'VaultPay Welcome Bonus',
        note: 'New account activation credit',
        amountCentavos: 100000,
        feeCentavos: 0
      });
      // Prevent double counting initial balance
      newUser.balanceCentavos = 100000;
      VaultStore.save();
      err.classList.add('hidden');
      this.showApp();
      this.toast('Welcome to VaultPay! ₱1,000.00 credited.');
    });

    document.getElementById('btn-logout').addEventListener('click', () => {
      QRModule.stopCamera();
      VaultStore.state.currentUser = null;
      VaultStore.save();
      this.showAuth();
    });

    document.getElementById('btn-theme-toggle').addEventListener('click', () => {
      const next = VaultStore.state.theme === 'pink' ? 'maroon-dark' : 'pink';
      VaultStore.state.theme = next;
      document.documentElement.setAttribute('data-theme', next);
      document.getElementById('theme-icon').textContent = next === 'pink' ? '🌙' : '🌸';
      VaultStore.save();
    });
  },

  bindNavigation() {
    document.querySelectorAll('[data-view]').forEach(btn => {
      btn.addEventListener('click', () => this.switchView(btn.dataset.view));
    });

    document.querySelectorAll('[data-goto]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.switchView(btn.dataset.goto);
        if (btn.dataset.cashtab === 'cashout') {
          document.getElementById('tab-cashout').click();
        } else if (btn.dataset.cashtab === 'cashin') {
          document.getElementById('tab-cashin').click();
        }
      });
    });

    document.getElementById('btn-toggle-balance').addEventListener('click', (e) => {
      VaultStore.state.balanceHidden = !VaultStore.state.balanceHidden;
      e.target.textContent = VaultStore.state.balanceHidden ? 'Show' : 'Hide';
      VaultStore.save();
      this.refreshDashboard();
    });
  },

  refreshDashboard() {
    const user = VaultStore.getActiveUser();
    if (!user) return;

    document.getElementById('dash-balance').textContent =
      MoneyEngine.formatPHP(user.balanceCentavos, VaultStore.state.balanceHidden);
    document.getElementById('card-holder-name').textContent = user.name;
    document.getElementById('card-wallet-id').textContent = user.walletId;
    document.getElementById('card-kyc-badge').textContent = `${user.kycStatus.toUpperCase()} TIER`;

    const dailyCap = VaultStore.getDailyLimitCentavos(user);
    const usedToday = VaultStore.getTodayOutgoingCentavos(user.id);
    const pct = Math.min(100, Math.round((usedToday / dailyCap) * 100));
    document.getElementById('limit-text').textContent =
      `${MoneyEngine.formatPHP(usedToday)} / ${MoneyEngine.formatPHP(dailyCap)}`;
    document.getElementById('limit-bar').style.width = `${pct}%`;

    const recent = VaultStore.state.transactions
      .filter(tx => tx.userId === user.id)
      .slice(0, 4);
    this.renderTxList(document.getElementById('recent-tx-list'), recent);
  },

  renderTxList(container, list) {
    if (!list.length) {
      container.innerHTML = `<p class="panel-sub text-center">No transactions recorded yet.</p>`;
      return;
    }

    container.innerHTML = list.map(tx => {
      const isCredit = tx.direction === 'credit';
      const sign = isCredit ? '+' : '-';
      const dateStr = new Date(tx.timestamp).toLocaleString('en-PH', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });
      return `
        <article class="tx-row" data-ref="${tx.refId}" tabindex="0" role="button">
          <div>
            <div class="tx-title">${tx.type} • ${tx.counterparty}</div>
            <div class="tx-meta">${dateStr} • <span class="mono">${tx.refId}</span></div>
          </div>
          <div class="text-right">
            <div class="tx-amount tabular-nums ${isCredit ? 'credit' : ''}">
              ${sign}${MoneyEngine.formatPHP(tx.netCentavos)}
            </div>
            <span class="status-pill status-${tx.status}">${tx.status}</span>
          </div>
        </article>
      `;
    }).join('');

    container.querySelectorAll('.tx-row').forEach(row => {
      row.addEventListener('click', () => this.openReceipt(row.dataset.ref));
    });
  },

  updateRecipientPreview() {
    const val = document.getElementById('send-recipient').value;
    const box = document.getElementById('recipient-preview');
    const peer = VaultStore.lookupRecipient(val);
    if (!peer) {
      box.classList.add('hidden');
      return null;
    }
    box.classList.remove('hidden');
    box.innerHTML = `<strong>Verified Recipient:</strong> ${peer.name} (<span class="mono">${peer.handle} • ${peer.walletId}</span>)`;
    return peer;
  },

  bindPaymentFlows() {
    // P2P Send
    const recipientInput = document.getElementById('send-recipient');
    recipientInput.addEventListener('input', () => this.updateRecipientPreview());

    document.querySelectorAll('.contact-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        recipientInput.value = chip.dataset.recipient;
        this.updateRecipientPreview();
      });
    });

    document.querySelectorAll('.preset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.getElementById('send-amount').value = btn.dataset.amount;
      });
    });

    document.getElementById('btn-open-scanner-inline').addEventListener('click', () => {
      this.switchView('scanner');
    });

    document.getElementById('send-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const err = document.getElementById('send-error');
      const peer = this.updateRecipientPreview();
      const amountCentavos = MoneyEngine.toCentavos(document.getElementById('send-amount').value);
      const note = document.getElementById('send-note').value.trim();
      const user = VaultStore.getActiveUser();

      if (!peer) {
        err.textContent = 'Recipient not found. Select a contact chip or enter a valid @handle / Wallet ID.';
        err.classList.remove('hidden');
        return;
      }
      if (!Number.isInteger(amountCentavos) || amountCentavos < 100) {
        err.textContent = 'Minimum transfer amount is ₱1.00.';
        err.classList.remove('hidden');
        return;
      }
      if (amountCentavos > user.balanceCentavos) {
        err.textContent = `Insufficient funds. Available balance is ${MoneyEngine.formatPHP(user.balanceCentavos)}.`;
        err.classList.remove('hidden');
        return;
      }

      err.classList.add('hidden');
      this.openConfirmModal({
        title: 'Confirm P2P Transfer',
        payload: {
          type: 'Send',
          direction: 'debit',
          counterparty: `${peer.name} (${peer.handle})`,
          note: note || 'Peer-to-peer transfer',
          amountCentavos,
          feeCentavos: 0,
          status: 'Completed'
        },
        onSuccess: () => {
          document.getElementById('send-form').reset();
          document.getElementById('recipient-preview').classList.add('hidden');
        }
      });
    });

    // QR Scanner Controls
    document.getElementById('btn-start-camera').addEventListener('click', () => QRModule.startCamera());
    document.querySelectorAll('.sim-qr-btn').forEach(btn => {
      btn.addEventListener('click', () => QRModule.parsePayload(btn.dataset.payload));
    });

    // Receive QR
    document.getElementById('receive-req-amount').addEventListener('input', () => this.renderReceiveQR());
    document.getElementById('btn-copy-wallet').addEventListener('click', () => {
      const user = VaultStore.getActiveUser();
      navigator.clipboard?.writeText(`${user.walletId} (${user.handle})`);
      this.toast(`Copied ${user.walletId} to clipboard`);
    });

    // Cash In / Cash Out Tabs & Live Fee Calculators
    const tabIn = document.getElementById('tab-cashin');
    const tabOut = document.getElementById('tab-cashout');
    const formIn = document.getElementById('cashin-form');
    const formOut = document.getElementById('cashout-form');

    tabIn.addEventListener('click', () => {
      tabIn.classList.add('active');
      tabOut.classList.remove('active');
      formIn.classList.remove('hidden');
      formOut.classList.add('hidden');
    });

    tabOut.addEventListener('click', () => {
      tabOut.classList.add('active');
      tabIn.classList.remove('active');
      formOut.classList.remove('hidden');
      formIn.classList.add('hidden');
    });

    const updateCashInBreakdown = () => {
      const [, feeStr] = document.getElementById('cashin-channel').value.split('|');
      const fee = Number(feeStr);
      const amt = Math.max(0, MoneyEngine.toCentavos(document.getElementById('cashin-amount').value) || 0);
      document.getElementById('ci-net').textContent = MoneyEngine.formatPHP(amt);
      document.getElementById('ci-fee').textContent = MoneyEngine.formatPHP(fee);
      document.getElementById('ci-total').textContent = MoneyEngine.formatPHP(amt + fee);
    };
    document.getElementById('cashin-channel').addEventListener('change', updateCashInBreakdown);
    document.getElementById('cashin-amount').addEventListener('input', updateCashInBreakdown);

    formIn.addEventListener('submit', (e) => {
      e.preventDefault();
      const err = document.getElementById('cashin-error');
      const [channel, feeStr] = document.getElementById('cashin-channel').value.split('|');
      const amt = MoneyEngine.toCentavos(document.getElementById('cashin-amount').value);
      if (!Number.isInteger(amt) || amt < 5000) {
        err.textContent = 'Minimum Cash-In amount is ₱50.00.';
        err.classList.remove('hidden');
        return;
      }
      err.classList.add('hidden');
      const tx = VaultStore.commitAtomicTransaction({
        type: 'Cash In',
        direction: 'credit',
        counterparty: channel,
        note: 'Wallet top-up',
        amountCentavos: amt,
        feeCentavos: Number(feeStr),
        status: 'Completed'
      });
      formIn.reset();
      updateCashInBreakdown();
      this.refreshDashboard();
      this.openReceipt(tx.refId);
    });

    const updateCashOutBreakdown = () => {
      const [, feeStr] = document.getElementById('cashout-channel').value.split('|');
      const fee = Number(feeStr);
      const amt = Math.max(0, MoneyEngine.toCentavos(document.getElementById('cashout-amount').value) || 0);
      document.getElementById('co-net').textContent = MoneyEngine.formatPHP(amt);
      document.getElementById('co-fee').textContent = MoneyEngine.formatPHP(fee);
      document.getElementById('co-total').textContent = MoneyEngine.formatPHP(amt + fee);
    };
    document.getElementById('cashout-channel').addEventListener('change', updateCashOutBreakdown);
    document.getElementById('cashout-amount').addEventListener('input', updateCashOutBreakdown);

    formOut.addEventListener('submit', (e) => {
      e.preventDefault();
      const err = document.getElementById('cashout-error');
      const [channel, feeStr, status] = document.getElementById('cashout-channel').value.split('|');
      const acct = document.getElementById('cashout-account').value.trim();
      const amt = MoneyEngine.toCentavos(document.getElementById('cashout-amount').value);
      const fee = Number(feeStr);
      const user = VaultStore.getActiveUser();

      if (acct.length < 6) {
        err.textContent = 'Enter a valid destination bank account number.';
        err.classList.remove('hidden');
        return;
      }
      if (!Number.isInteger(amt) || amt < 10000) {
        err.textContent = 'Minimum Cash-Out amount is ₱100.00.';
        err.classList.remove('hidden');
        return;
      }
      if (amt + fee > user.balanceCentavos) {
        err.textContent = 'Total deduction (amount + fee) exceeds available balance.';
        err.classList.remove('hidden');
        return;
      }

      err.classList.add('hidden');
      this.openConfirmModal({
        title: 'Confirm Cash-Out Withdrawal',
        payload: {
          type: 'Cash Out',
          direction: 'debit',
          counterparty: `${channel} (${acct})`,
          note: status === 'Pending' ? 'PESONet batch clearing' : 'InstaPay real-time withdrawal',
          amountCentavos: amt,
          feeCentavos: fee,
          status
        },
        onSuccess: () => {
          formOut.reset();
          updateCashOutBreakdown();
        }
      });
    });

    // Ledger Filtering & CSV Export
    ['filter-search', 'filter-type', 'filter-status'].forEach(id => {
      document.getElementById(id).addEventListener('input', () => this.renderLedger());
    });

    document.getElementById('btn-export-csv').addEventListener('click', () => {
      const user = VaultStore.getActiveUser();
      const rows = VaultStore.state.transactions.filter(tx => tx.userId === user.id);
      const csv = [
        'ReferenceID,Type,Counterparty,AmountPHP,FeePHP,Status,Timestamp',
        ...rows.map(r => `${r.refId},"${r.type}","${r.counterparty}",${(r.amountCentavos / 100).toFixed(2)},${(r.feeCentavos / 100).toFixed(2)},${r.status},"${new Date(r.timestamp).toISOString()}"`)
      ].join('\n');
      const blob = new Blob([csv], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `VaultPay_Ledger_${user.walletId}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    });

    // Profile Save
    document.getElementById('profile-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const user = VaultStore.getActiveUser();
      user.name = document.getElementById('prof-name').value.trim() || user.name;
      const rawHandle = document.getElementById('prof-handle').value.trim();
      user.handle = rawHandle.startsWith('@') ? rawHandle : `@${rawHandle}`;
      user.kycStatus = document.getElementById('prof-kyc').value;
      VaultStore.save();
      this.renderProfile();
      this.refreshDashboard();
      this.toast('Profile & KYC settings updated');
    });
  },

  renderReceiveQR() {
    const user = VaultStore.getActiveUser();
    const reqAmt = document.getElementById('receive-req-amount').value || '0.00';
    const payload = `VPAY|${user.handle}|${user.name}|${reqAmt}|QR Payment`;
    QRModule.renderDeterministicQR(document.getElementById('generated-qr-box'), payload);
    document.getElementById('receive-name').textContent = user.name;
    document.getElementById('receive-handle').textContent = `${user.handle} • ${user.walletId}`;
  },

  renderLedger() {
    const user = VaultStore.getActiveUser();
    const q = document.getElementById('filter-search').value.trim().toLowerCase();
    const typeFilter = document.getElementById('filter-type').value;
    const statusFilter = document.getElementById('filter-status').value;

    const filtered = VaultStore.state.transactions.filter(tx => {
      if (tx.userId !== user.id) return false;
      if (typeFilter !== 'ALL' && tx.type !== typeFilter) return false;
      if (statusFilter !== 'ALL' && tx.status !== statusFilter) return false;
      if (q && !(`${tx.refId} ${tx.counterparty} ${tx.note}`.toLowerCase().includes(q))) return false;
      return true;
    });

    this.renderTxList(document.getElementById('full-tx-list'), filtered);
  },

  renderProfile() {
    const user = VaultStore.getActiveUser();
    const initials = user.name.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
    document.getElementById('profile-avatar').textContent = initials;
    document.getElementById('profile-display-name').textContent = user.name;
    document.getElementById('profile-meta').textContent = `${user.handle} • ${user.walletId}`;
    document.getElementById('profile-kyc-pill').textContent =
      `KYC ${user.kycStatus} (${MoneyEngine.formatPHP(VaultStore.getDailyLimitCentavos(user))}/day)`;

    document.getElementById('prof-name').value = user.name;
    document.getElementById('prof-handle').value = user.handle;
    document.getElementById('prof-kyc').value = user.kycStatus;
  },

  openConfirmModal({ title, payload, onSuccess }) {
    VaultStore.pendingAction = { payload, onSuccess };
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-pin-input').value = '';
    document.getElementById('confirm-error').classList.add('hidden');

    document.getElementById('confirm-summary').innerHTML = `
      <div><span>Recipient / Channel</span><strong>${payload.counterparty}</strong></div>
      <div><span>Principal Amount</span><span>${MoneyEngine.formatPHP(payload.amountCentavos)}</span></div>
      <div><span>Service Fee</span><span>${MoneyEngine.formatPHP(payload.feeCentavos)}</span></div>
      <div class="total-row"><span>Total Deduction</span><span>${MoneyEngine.formatPHP(payload.amountCentavos + payload.feeCentavos)}</span></div>
    `;
    document.getElementById('confirm-modal').classList.remove('hidden');
    document.getElementById('confirm-pin-input').focus();
  },

  bindModals() {
    const modal = document.getElementById('confirm-modal');
    const execBtn = document.getElementById('btn-execute-confirm');

    document.getElementById('btn-cancel-confirm').addEventListener('click', () => {
      modal.classList.add('hidden');
      VaultStore.pendingAction = null;
    });

    execBtn.addEventListener('click', () => {
      if (VaultStore.isProcessing || !VaultStore.pendingAction) return;
      const pinVal = document.getElementById('confirm-pin-input').value.trim();
      const err = document.getElementById('confirm-error');
      const user = VaultStore.getActiveUser();

      if (VaultStore.hashSecret(pinVal) !== user.pinHash) {
        err.textContent = 'Incorrect 4-digit PIN (Demo PIN is 1234).';
        err.classList.remove('hidden');
        return;
      }

      // Double-submit lock
      VaultStore.isProcessing = true;
      execBtn.disabled = true;
      execBtn.textContent = 'Authorizing...';

      setTimeout(() => {
        try {
          const { payload, onSuccess } = VaultStore.pendingAction;
          const tx = VaultStore.commitAtomicTransaction(payload);
          if (onSuccess) onSuccess();
          modal.classList.add('hidden');
          this.refreshDashboard();
          this.openReceipt(tx.refId);
        } catch (ex) {
          err.textContent = ex.message;
          err.classList.remove('hidden');
        } finally {
          VaultStore.isProcessing = false;
          VaultStore.pendingAction = null;
          execBtn.disabled = false;
          execBtn.textContent = 'Authorize & Pay';
        }
      }, 320);
    });

    document.getElementById('btn-close-receipt').addEventListener('click', () => {
      document.getElementById('receipt-modal').classList.add('hidden');
    });

    document.getElementById('btn-print-receipt').addEventListener('click', () => window.print());
  },

  openReceipt(refId) {
    const tx = VaultStore.state.transactions.find(t => t.refId === refId);
    if (!tx) return;

    document.getElementById('rec-status-badge').textContent = tx.status;
    document.getElementById('rec-amount').textContent = MoneyEngine.formatPHP(tx.netCentavos);
    document.getElementById('receipt-rows').innerHTML = `
      <div><span>Reference ID</span><strong class="mono">${tx.refId}</strong></div>
      <div><span>Transaction Type</span><span>${tx.type}</span></div>
      <div><span>Counterparty</span><span>${tx.counterparty}</span></div>
      <div><span>Principal</span><span>${MoneyEngine.formatPHP(tx.amountCentavos)}</span></div>
      <div><span>Fee</span><span>${MoneyEngine.formatPHP(tx.feeCentavos)}</span></div>
      <div><span>Date & Time</span><span>${new Date(tx.timestamp).toLocaleString('en-PH')}</span></div>
      <div><span>Memo</span><span>${tx.note}</span></div>
    `;
    document.getElementById('receipt-modal').classList.remove('hidden');
  }
};

document.addEventListener('DOMContentLoaded', () => {
  VaultStore.init();
  UI.init();
});