class TempNumberApp {
    constructor() {
        this.socket = null;
        this.currentActivation = null;
        this.timer = null;
        this.countries = [];
        this.services = [];
        this.selectedService = null;
        this.selectedCountry = null;
        this.channel = 'sms';
        this.init();
    }

    async init() {
        await this.loadCountries();
        await this.loadServices();
        this.loadStats();
        this.setupEventListeners();
        this.setupWebSocket();
        await this.loadBalance();
        this.checkAuthentication();
        await this.resumeSession();
        this.loadApiKey();
    }

    // Global fetch wrapper — auto-refreshes token on 401
    async fetchWithAuth(url, options = {}) {
        const token = localStorage.getItem('token');
        if (!token) {
            window.location.href = '/app/create-account';
            return null;
        }

        options.headers = {
            ...options.headers,
            'Authorization': `Bearer ${token}`
        };

        let response = await fetch(url, options);

        if (response.status === 401) {
            const refreshed = await this.refreshAccessToken();
            if (refreshed) {
                const newToken = localStorage.getItem('token');
                options.headers['Authorization'] = `Bearer ${newToken}`;
                response = await fetch(url, options);
            } else {
                // Refresh failed — clear session and redirect
                localStorage.removeItem('token');
                localStorage.removeItem('accessToken');
                localStorage.removeItem('refreshToken');
                localStorage.removeItem('user');
                window.location.href = '/app/create-account';
                return null;
            }
        }

        return response;
    }

    // Success-rate badges on service cards (public transparency, like 5sim's stats page)
    async loadStats() {
        try {
            const res = await fetch('/api/services/stats');
            if (!res.ok) return;
            this.stats = await res.json();
            document.querySelectorAll('.service-card').forEach(card => {
                const s = this.stats[card.dataset.service];
                if (!s || s.total < 3) return; // not enough data to be meaningful
                const badge = document.createElement('div');
                badge.className = 'success-badge';
                badge.textContent = `${s.rate}%`;
                badge.title = `${s.received}/${s.total} codes delivered`;
                card.appendChild(badge);
            });
        } catch (e) { /* non-critical */ }
    }

    async loadApiKey() {
        const el = document.getElementById('apiKeyDisplay');
        if (!el) return;
        const token = localStorage.getItem('token');
        if (!token) return;
        try {
            const res = await this.fetchWithAuth('/api/user/profile');
            if (res && res.ok) {
                const user = await res.json();
                el.textContent = user.apiKey || 'Unavailable';
            }
        } catch (e) { el.textContent = 'Unavailable'; }
    }

    // Restore an in-flight activation after page reload and show history
    async resumeSession() {
        const token = localStorage.getItem('token');
        if (!token) return;
        try {
            const res = await this.fetchWithAuth('/api/activations');
            if (!res || !res.ok) return;
            const list = await res.json();
            this.renderHistory(list);

            const active = list.find(a =>
                ['smsRequested', 'retryRequested'].includes(a.status) &&
                new Date(a.expires_at) > new Date()
            );
            if (active) this.resumeActivation(active);
        } catch (e) {
            console.error('Error resuming session:', e);
        }
    }

    resumeActivation(a) {
        const created = new Date(a.created_at).getTime();
        const expires = new Date(a.expires_at).getTime();
        this.currentActivation = {
            id: a.id,
            number: a.number,
            status: a.status,
            startTime: created,
            duration: Math.max(expires - created, 60000)
        };

        // Join WebSocket room for this activation
        if (this.socket) {
            this.socket.emit('join-activation', a.id);
        }
        this.startStatusPolling();

        document.getElementById('activationNumber').textContent = a.number;
        document.getElementById('activationSection').style.display = 'block';
        document.getElementById('numberSection').style.display = 'none';
        document.getElementById('serviceSection').style.display = 'none';
        document.getElementById('countrySection').style.display = 'none';

        if (a.message) {
            this.addSmsMessage({ from: a.service || 'Service', message: a.message });
            document.querySelector('.activation-status').textContent = 'SMS Received';
            document.querySelector('.activation-status').className = 'activation-status received';
        }
        this.startTimer();
    }

    renderHistory(list) {
        const el = document.getElementById('historyList');
        if (!el) return;
        if (!list.length) {
            el.innerHTML = '<div class="no-messages" style="padding:20px">No activations yet — your numbers and codes will appear here.</div>';
            return;
        }
        el.innerHTML = list.slice(0, 10).map(a => `
            <div class="history-item">
                <div>
                    <div style="font-weight:700;font-family:monospace">${a.number || '—'}</div>
                    <div style="font-size:12px;color:var(--gray-400)">${a.service || ''} · ${new Date(a.created_at).toLocaleString()}</div>
                </div>
                <div style="text-align:right">
                    ${a.code ? `<div style="color:var(--success);font-weight:800;font-size:18px;letter-spacing:2px">${a.code}</div>` : ''}
                    <span class="activation-status ${a.status === 'smsReceived' ? 'received' : ['expired','cancelled','failed'].includes(a.status) ? 'expired' : 'pending'}" style="font-size:11px;padding:4px 10px">${a.status}</span>
                </div>
            </div>`).join('');
    }

    checkAuthentication() {
        const token = localStorage.getItem('token');
        if (!token) {
            window.location.href = '/app/create-account';
        }
    }

    async loadCountries() {
        try {
            const response = await fetch('/api/services/countries');
            if (response.ok) {
                this.countries = await response.json();
                this.renderCountries();
            } else {
                console.error('Failed to load countries');
                this.showToast('Failed to load countries', 'error');
            }
        } catch (error) {
            console.error('Error loading countries:', error);
            this.showToast('Error loading countries', 'error');
        }
    }

    async loadServices() {
        try {
            const response = await fetch('/api/services');
            if (response.ok) {
                this.services = await response.json();
            } else {
                console.error('Failed to load services');
            }
        } catch (error) {
            console.error('Error loading services:', error);
        }
    }

    // High-demand markets pinned on top so mobile users don't scroll 150+ cards.
    // Filtered against the live country list at render time.
    static POPULAR_CODES = new Set([
        'us', 'gb', 'de', 'fr', 'nl', 'es', 'it', 'pl', 'se', 'no', 'dk', 'fi',
        'be', 'at', 'ie', 'pt', 'ch', 'ca', 'au', 'za', 'ng', 'ke', 'gh', 'eg',
        'in', 'pk', 'bd', 'ph', 'id', 'vn', 'th', 'my', 'hk', 'tw', 'jp', 'kr',
        'br', 'mx', 'ar', 'co', 'sa', 'ae', 'tr', 'il', 'ru', 'cn',
    ]);

    countryCardHtml(country, extraClass = '') {
        return `
            <div class="country-card ${extraClass}" data-country="${country.code}" onclick="app.selectCountry('${country.code}')">
                <img src="https://flagcdn.com/w80/${country.code}.png"
                     alt="${country.name}"
                     class="country-flag"
                     loading="lazy"
                     onerror="this.style.display='none'">
                <div class="country-info">
                    <div class="country-name">${country.name}</div>
                    <div class="country-price"><span>On-demand</span> numbers</div>
                </div>
            </div>`;
    }

    renderCountries(filter = '') {
        const grid = document.getElementById('countryGrid');
        if (!grid) return;

        const q = (filter || '').toLowerCase().trim();
        const filtered = q
            ? this.countries.filter(c =>
                c.name.toLowerCase().includes(q) ||
                c.code.toLowerCase().includes(q) ||
                (c.fiveSimName && c.fiveSimName.toLowerCase().includes(q))
            )
            : this.countries;

        if (filtered.length === 0) {
            grid.innerHTML = `<div style="grid-column: 1/-1; text-align: center; padding: 40px; color: var(--gray-400);">
                <i class="fas fa-search" style="font-size: 32px; margin-bottom: 12px; display: block;"></i>
                No countries match "${filter}"
            </div>`;
            return;
        }

        // Search mode: flat filtered list (user knows what they want)
        if (q) {
            grid.innerHTML = filtered.map(c => this.countryCardHtml(c)).join('');
            return;
        }

        // Browse mode: Popular pinned on top, rest collapsed behind a toggle —
        // keeps the grid short on phones while every country stays one tap away.
        const popular = filtered.filter(c => TempNumberApp.POPULAR_CODES.has(c.code));
        const rest = filtered.filter(c => !TempNumberApp.POPULAR_CODES.has(c.code));

        grid.innerHTML = `
            ${popular.length ? `
                <div class="cg-label"><i class="fas fa-star" style="color:var(--warning);margin-right:6px"></i>Popular destinations</div>
                ${popular.map(c => this.countryCardHtml(c, 'popular')).join('')}
            ` : ''}
            <div class="cg-label" id="cgAllLabel" style="display:none"><i class="fas fa-globe" style="margin-right:6px"></i>All countries</div>
            ${rest.map(c => this.countryCardHtml(c, 'cg-rest')).join('')}
            ${rest.length ? `
                <button type="button" class="cg-toggle" id="cgToggle" onclick="app.toggleAllCountries()">
                    Show all ${rest.length} countries <i class="fas fa-chevron-down"></i>
                </button>
            ` : ''}
        `;
    }

    toggleAllCountries() {
        const grid = document.getElementById('countryGrid');
        if (!grid) return;
        const open = grid.classList.toggle('show-all');
        const btn = document.getElementById('cgToggle');
        const label = document.getElementById('cgAllLabel');
        if (btn) {
            btn.innerHTML = open
                ? 'Show less <i class="fas fa-chevron-up"></i>'
                : `Show all ${grid.querySelectorAll('.cg-rest').length} countries <i class="fas fa-chevron-down"></i>`;
        }
        if (label) label.style.display = open ? '' : 'none';
    }

    filterCountries(query) {
        this.renderCountries(query);
    }

    setChannel(channel) {
        this.channel = channel === 'call' ? 'call' : 'sms';
        document.querySelectorAll('.channel-btn').forEach(btn => {
            const active = btn.dataset.channel === this.channel;
            btn.style.border = `1px solid ${active ? 'var(--primary)' : 'var(--gray-600,#475569)'}`;
            btn.style.background = active ? 'rgba(99,102,241,.15)' : 'transparent';
            btn.style.color = active ? 'var(--primary-light)' : 'var(--gray-300,#cbd5e1)';
        });
    }

    setupEventListeners() {
        document.querySelectorAll('.service-card').forEach(card => {
            card.addEventListener('click', () => {
                const service = card.dataset.service;
                this.selectService(service);
            });
        });
    }

    setupWebSocket() {
        // Send the JWT so the server can authorize activation-room joins
        this.socket = io({ auth: { token: localStorage.getItem('token') } });

        this.socket.on('connect', () => {
            console.log('Connected to WebSocket server');
        });

        this.socket.on('activation-sms', (data) => this.onActivationMessage(data));
        this.socket.on('activation-call', (data) => this.onActivationMessage(data));

        this.socket.on('activation-expired', (data) => {
            if (this.currentActivation && this.currentActivation.id === data.id) {
                this.expireActivation();
                if (data.refunded) {
                    this.showToast('No SMS received — your balance was refunded', 'warning');
                    this.loadBalance();
                }
            }
            this.resumeSession();
        });

        this.socket.on('disconnect', () => {
            console.log('Disconnected from WebSocket server');
        });
    }

    onActivationMessage(data) {
        if (this.currentActivation && this.currentActivation.id === data.id) {
            this.addSmsMessage(data);
            const isCall = data.channel === 'call';
            document.querySelector('.activation-status').textContent = isCall ? 'Call Received' : 'SMS Received';
            document.querySelector('.activation-status').className = 'activation-status received';
            this.showToast(isCall ? 'Verification call received!' : 'SMS received!', 'success');
        }
        this.resumeSession();
    }

    async refreshAccessToken() {
        const refreshToken = localStorage.getItem('refreshToken');
        if (!refreshToken) return false;
        try {
            const res = await fetch('/api/auth/refresh', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ refreshToken })
            });
            if (!res.ok) return false;
            const data = await res.json();
            localStorage.setItem('token', data.accessToken);
            localStorage.setItem('accessToken', data.accessToken);
            if (data.refreshToken) localStorage.setItem('refreshToken', data.refreshToken);
            // Keep the socket's auth fresh so reconnects aren't rejected
            if (this.socket) this.socket.auth = { token: data.accessToken };
            return true;
        } catch {
            return false;
        }
    }

    async loadBalance() {
        try {
            const response = await this.fetchWithAuth('/api/user/balance');
            if (!response || !response.ok) return;
            const data = await response.json();
            document.querySelector('.balance-amount').textContent = `$${data.balance.toFixed(2)}`;
        } catch (error) {
            console.error('Error loading balance:', error);
            document.querySelector('.balance-amount').textContent = '$0.00';
        }
    }

    selectCountry(countryCode) {
        this.showLoading();
        
        setTimeout(() => {
            this.hideLoading();
            this.loadNumbers(countryCode);
        }, 1000);
    }

    selectService(service) {
        document.querySelectorAll('.service-card').forEach(card => {
            card.classList.remove('selected');
        });
        
        document.querySelector(`[data-service="${service}"]`).classList.add('selected');
        this.selectedService = service;
        this.showToast(`Selected ${service}`, 'success');
    }

    async loadNumbers(countryCode) {
        const country = this.countries.find(c => c.code === countryCode);
        if (!country) {
            this.showToast('Country not found', 'error');
            return;
        }

        this.selectedCountry = countryCode;

        // Get dynamic price + stock from API (provider cost + margin)
        let price = '$0.50'; // Default fallback
        let inStock = true;
        if (this.selectedService && this.selectedService !== 'voice') {
            try {
                const res = await fetch(`/api/services/${this.selectedService}/countries/${countryCode}`);
                if (res.ok) {
                    const data = await res.json();
                    price = `$${data.price.toFixed(2)}`;
                    inStock = data.available !== false;
                } else if (res.status === 404) {
                    inStock = false;
                }
            } catch (e) {
                // Fallback to static price
                const service = this.services.find(s => s.id === this.selectedService);
                if (service) price = `$${service.price.toFixed(2)}`;
            }
        } else if (this.selectedService === 'voice') {
            price = '$1.50'; // Voice call pricing
        }

        const numberList = document.getElementById('numberList');
        if (!numberList) return;

        // Numbers are assigned instantly by the provider on activation —
        // no need to pick from a list. When the provider shows zero stock,
        // say so instead of letting the user pay for a failed purchase.
        numberList.innerHTML = inStock ? `
            <div class="number-card" onclick="app.selectNumber('', '${country.name}', '${price}')">
                <div class="number-icon">
                    <i class="fas fa-bolt"></i>
                </div>
                <div class="number-info">
                    <div class="number-display">Instant Activation</div>
                    <div class="number-meta">${country.name} &middot; ${price} &middot; Auto-refund if no SMS arrives</div>
                </div>
                <div class="number-action">Activate</div>
            </div>
        ` : `
            <div class="number-card" style="opacity:.6;cursor:default">
                <div class="number-icon" style="background:rgba(239,68,68,.15);color:var(--danger,#ef4444)">
                    <i class="fas fa-ban"></i>
                </div>
                <div class="number-info">
                    <div class="number-display">Out of Stock</div>
                    <div class="number-meta">${country.name} &middot; temporarily unavailable — try another country</div>
                </div>
                <div class="number-action" style="background:rgba(255,255,255,.06);color:var(--gray-400)">Unavailable</div>
            </div>
        `;

        document.getElementById('countrySection').style.display = 'none';
        document.getElementById('numberSection').style.display = 'block';
        document.getElementById('numberSection')?.scrollIntoView?.({ behavior: 'smooth' });
    }

    async selectNumber(number, country, price) {
        if (!this.selectedService) {
            this.showToast('Please select a service first', 'error');
            return;
        }

        this.showLoading();

        try {
            const countryCode = this.countries.find(c => c.name === country)?.code || 'us';

            const response = await this.fetchWithAuth('/api/activations', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    serviceId: this.selectedService,
                    countryId: countryCode,
                    channel: this.channel
                })
            });

            if (!response) return; // fetchWithAuth already redirected
            const data = await response.json();

            if (!response.ok) {
                if (response.status === 402) {
                    this.showToast('Insufficient balance. Redirecting to add funds...', 'error');
                    setTimeout(() => {
                        window.location.href = '/app/funds';
                    }, 1500);
                    return;
                }
                if (response.status === 503) {
                    this.showToast('Service temporarily unavailable. Please try again later.', 'warning');
                    return;
                }
                throw new Error(data.error || 'Failed to activate number');
            }

            this.hideLoading();
            this.activateNumber(data);
            this.showToast(`Number activated: ${data.number}`, 'success');

        } catch (error) {
            this.hideLoading();
            this.showToast(error.message || 'Failed to activate number', 'error');
        }
    }

    activateNumber(data) {
        this.currentActivation = {
            id: data.id,
            number: data.number,
            status: data.status,
            country: this.selectedCountry,
            startTime: Date.now(),
            duration: 15 * 60 * 1000 // matches backend expires_at (15 min)
        };

        // Join WebSocket room for this activation
        if (this.socket) {
            this.socket.emit('join-activation', data.id);
        }
        this.startStatusPolling();

        document.getElementById('activationNumber').textContent = data.number;
        document.getElementById('activationSection').style.display = 'block';
        document.getElementById('numberSection').style.display = 'none';
        
        // Clear previous messages
        const messagesContainer = document.getElementById('activationMessages');
        messagesContainer.innerHTML = '<div class="no-messages">Waiting for SMS...</div>';
        
        this.startTimer();
        
        // Update balance display
        if (data.remaining_balance !== undefined) {
            document.querySelector('.balance-amount').textContent = `$${data.remaining_balance.toFixed(2)}`;
        }
    }

    // Polling fallback — if the socket drops (proxy restart, network blip),
    // the activation status is still picked up within a few seconds.
    startStatusPolling() {
        this.stopStatusPolling();
        this.statusPoll = setInterval(() => this.pollActivationStatus(), 4000);
    }

    stopStatusPolling() {
        if (this.statusPoll) {
            clearInterval(this.statusPoll);
            this.statusPoll = null;
        }
    }

    async pollActivationStatus() {
        if (!this.currentActivation) { this.stopStatusPolling(); return; }
        try {
            const res = await this.fetchWithAuth(`/api/activations/${this.currentActivation.id}`);
            if (!res || !res.ok) return;
            const a = await res.json();

            if (a.status === 'smsReceived') {
                if (this.currentActivation.status !== 'smsReceived') {
                    this.currentActivation.status = 'smsReceived';
                    this.addSmsMessage({
                        from: a.service || 'Service',
                        message: a.message || (a.code ? `Your code: ${a.code}` : 'SMS received')
                    });
                    document.querySelector('.activation-status').textContent = 'SMS Received';
                    document.querySelector('.activation-status').className = 'activation-status received';
                    this.showToast('SMS received!', 'success');
                    this.loadBalance();
                }
                this.stopStatusPolling();
            } else if (['expired', 'cancelled', 'failed'].includes(a.status)) {
                this.currentActivation.status = a.status;
                this.expireActivation();
                this.loadBalance();
            }
        } catch { /* transient network error — keep polling */ }
    }

    startTimer() {
        if (this.timer) clearInterval(this.timer);
        
        this.timer = setInterval(() => {
            if (!this.currentActivation) return;
            
            const elapsed = Date.now() - this.currentActivation.startTime;
            const remaining = this.currentActivation.duration - elapsed;
            
            if (remaining <= 0) {
                this.expireActivation();
                return;
            }
            
            const minutes = Math.floor(remaining / 60000);
            const seconds = Math.floor((remaining % 60000) / 1000);
            document.getElementById('timerDisplay').textContent = 
                `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
        }, 1000);
    }

    simulateIncomingSMS() {
        const messages = [
            'Your verification code is: 123456',
            'WhatsApp code: 789012',
            'Telegram login code: 345678',
            'Your Google verification code is 901234',
            'Facebook security code: 567890'
        ];
        
        const senders = [
            'WhatsApp',
            'Telegram',
            'Google',
            'Facebook',
            'Instagram'
        ];
        
        const message = messages[Math.floor(Math.random() * messages.length)];
        const sender = senders[Math.floor(Math.random() * senders.length)];
        
        this.addSmsMessage({
            from: sender,
            message: message,
            timestamp: new Date().toISOString()
        });
        
        document.querySelector('.activation-status').textContent = 'SMS Received';
        document.querySelector('.activation-status').className = 'activation-status received';
    }

    addSmsMessage(data) {
        const messagesContainer = document.getElementById('activationMessages');
        const noMessages = messagesContainer.querySelector('.no-messages');
        if (noMessages) noMessages.remove();
        
        const messageDiv = document.createElement('div');
        messageDiv.className = 'sms-message';
        messageDiv.innerHTML = `
            <div class="sms-from">From: ${data.from}</div>
            <div class="sms-text">${data.message}</div>
        `;
        
        messagesContainer.appendChild(messageDiv);
    }

    expireActivation() {
        this.stopStatusPolling();
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        
        this.showToast('Number expired', 'warning');
        document.getElementById('timerDisplay').textContent = '00:00';
        document.querySelector('.activation-status').textContent = 'Expired';
        document.querySelector('.activation-status').className = 'activation-status expired';
    }

    showLoading() {
        document.getElementById('loadingOverlay').classList.add('active');
    }

    hideLoading() {
        document.getElementById('loadingOverlay').classList.remove('active');
    }

    showToast(message, type = 'info') {
        const container = document.getElementById('toastContainer');
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        
        const icon = type === 'success' ? 'check-circle' : 
                    type === 'error' ? 'exclamation-circle' : 
                    type === 'warning' ? 'exclamation-triangle' : 'info-circle';
        
        toast.innerHTML = `<i class="fas fa-${icon}"></i><span>${message}</span>`;
        container.appendChild(toast);
        
        setTimeout(() => {
            toast.style.animation = 'slideOut 0.5s ease forwards';
            setTimeout(() => toast.remove(), 500);
        }, 3000);
    }
}

async function cancelActivation() {
    if (!app.currentActivation) return;
    const activationId = app.currentActivation.id;
    const token = localStorage.getItem('token');

    app.currentActivation = null;
    if (app.timer) {
        clearInterval(app.timer);
        app.timer = null;
    }
    document.getElementById('activationSection').style.display = 'none';
    document.getElementById('numberSection').style.display = 'block';

    try {
        const res = await app.fetchWithAuth(`/api/activations/${activationId}/cancel`, {
            method: 'POST'
        });
        if (!res) return;
        const data = await res.json();
        if (res.ok) {
            if (data.refunded > 0) {
                app.showToast(`Cancelled — $${data.refunded.toFixed(2)} refunded to your balance`, 'success');
            } else {
                app.showToast('Activation cancelled', 'warning');
            }
            if (data.balance !== undefined) {
                document.querySelector('.balance-amount').textContent = `$${data.balance.toFixed(2)}`;
            }
        } else {
            app.showToast(data.error || 'Could not cancel activation', 'error');
        }
    } catch (e) {
        app.showToast('Could not reach server — activation will auto-expire and refund', 'error');
    }
}

function getNewNumber() {
    if (app.currentActivation) {
        const countryCode = app.currentActivation.country;
        cancelActivation();
        if (countryCode) {
            app.selectCountry(countryCode);
        }
    }
}

// Initialize app
const app = new TempNumberApp();

// Show Admin nav button for admin users
try {
    const storedUser = JSON.parse(localStorage.getItem('user') || '{}');
    if (storedUser.isAdmin) {
        const adminBtn = document.getElementById('adminNavBtn');
        if (adminBtn) adminBtn.style.display = 'flex';
    }
} catch (_) { /* ignore */ }

// Add CSS for selected service
const style = document.createElement('style');
style.textContent = `
    .service-card.selected {
        border-color: var(--primary) !important;
        box-shadow: var(--shadow-md) !important;
        transform: translateY(-3px) !important;
    }
    
    .activation-status.expired {
        background: var(--error);
        color: white;
    }

    .history-item {
        display: flex;
        justify-content: space-between;
        align-items: center;
        background: rgba(255,255,255,0.04);
        border: 1px solid rgba(255,255,255,0.08);
        border-radius: 12px;
        padding: 14px 18px;
        gap: 12px;
    }

    .service-card { position: relative; }

    .success-badge {
        position: absolute;
        top: 8px;
        right: 8px;
        background: rgba(16, 185, 129, 0.2);
        border: 1px solid rgba(16, 185, 129, 0.4);
        color: var(--success);
        font-size: 11px;
        font-weight: 800;
        padding: 2px 8px;
        border-radius: 100px;
    }
    
    @keyframes slideOut {
        to {
            transform: translateX(100%);
            opacity: 0;
        }
    }
`;
document.head.appendChild(style);
