class AuthManager {
    constructor() {
        this.currentTab = 'email';
        this.isLoginMode = false;
        this.init();
    }

    init() {
        this.setupTabSwitching();
        this.setupFormValidation();
        this.setupPasswordStrength();
        this.setupModeToggle();
    }

    setupModeToggle() {
        // Mode toggling is triggered globally via switchToLogin() from the page
    }

    toggleMode() {
        this.isLoginMode = !this.isLoginMode;
        this.updateFormMode();
    }

    updateFormMode() {
        const title = document.querySelector('.auth-header h2');
        const subtitle = document.querySelector('.auth-header p');
        const navBtn = document.querySelector('.navbar .nav-btn');
        const footer = document.querySelector('.auth-footer p');
        const tabs = document.querySelector('.auth-tabs');
        const confirmInput = document.getElementById('confirmPassword');
        const termsInput = document.getElementById('terms');
        const confirmGroup = confirmInput ? confirmInput.closest('.form-group') : null;
        const termsGroup = termsInput ? termsInput.closest('.form-group') : null;
        const forgotGroup = document.getElementById('forgotGroup');
        const submitBtn = document.querySelector('#emailForm .auth-btn');

        if (this.isLoginMode) {
            if (title) title.textContent = 'Welcome Back';
            if (subtitle) subtitle.textContent = 'Sign in to access your account';
            if (navBtn) navBtn.innerHTML = '<i class="fas fa-user-plus"></i> Create Account';
            if (footer) footer.innerHTML = 'Don\'t have an account? <a href="#" onclick="switchToLogin();return false;">Create one</a>';
            if (tabs) tabs.style.display = 'none';
            // Hidden required fields would silently block HTML5 form submission
            if (confirmGroup) confirmGroup.style.display = 'none';
            if (termsGroup) termsGroup.style.display = 'none';
            if (confirmInput) confirmInput.required = false;
            if (termsInput) termsInput.required = false;
            if (forgotGroup) forgotGroup.style.display = 'block';
            if (submitBtn) submitBtn.innerHTML = '<i class="fas fa-sign-in-alt"></i> Sign In';
            this.switchTab('email');
        } else {
            if (title) title.textContent = 'Create Account';
            if (subtitle) subtitle.textContent = 'Join thousands of users worldwide';
            if (navBtn) navBtn.innerHTML = '<i class="fas fa-sign-in-alt"></i> Sign In';
            if (footer) footer.innerHTML = 'Already have an account? <a href="#" onclick="switchToLogin();return false;">Sign in here</a>';
            if (tabs) tabs.style.display = 'flex';
            if (confirmGroup) confirmGroup.style.display = 'block';
            if (termsGroup) termsGroup.style.display = 'block';
            if (confirmInput) confirmInput.required = true;
            if (termsInput) termsInput.required = true;
            if (forgotGroup) forgotGroup.style.display = 'none';
            if (submitBtn) submitBtn.innerHTML = '<i class="fas fa-user-plus"></i> Create Account';
        }
    }

    setupTabSwitching() {
        document.querySelectorAll('.tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.dataset.tab;
                this.switchTab(tab);
            });
        });
    }

    switchTab(tab) {
        // Update buttons
        document.querySelectorAll('.tab-btn').forEach(btn => {
            btn.classList.remove('active');
        });
        document.querySelector(`[data-tab="${tab}"]`).classList.add('active');

        // Update content
        document.querySelectorAll('.tab-content').forEach(content => {
            content.classList.remove('active');
        });
        document.getElementById(`${tab}-tab`).classList.add('active');

        this.currentTab = tab;
    }

    setupFormValidation() {
        // Email form
        document.getElementById('emailForm').addEventListener('submit', (e) => {
            e.preventDefault();
            this.handleEmailSignup();
        });

        // Phone form
        document.getElementById('phoneForm').addEventListener('submit', (e) => {
            e.preventDefault();
            this.handlePhoneSignup();
        });

        // Real-time validation
        document.getElementById('confirmPassword').addEventListener('input', (e) => {
            this.validatePasswordMatch();
        });

        document.getElementById('email').addEventListener('input', (e) => {
            this.validateEmail(e.target.value);
        });
    }

    setupPasswordStrength() {
        document.getElementById('password').addEventListener('input', (e) => {
            this.checkPasswordStrength(e.target.value);
        });
    }

    checkPasswordStrength(password) {
        const strengthEl = document.getElementById('passwordStrength');
        const criteria = {
            length: password.length >= 8,
            uppercase: /[A-Z]/.test(password),
            lowercase: /[a-z]/.test(password),
            number: /\d/.test(password),
            special: /[!@#$%^&*(),.?":{}|<>]/.test(password)
        };

        const score = Object.values(criteria).filter(Boolean).length;
        let strength = '';
        let color = '';

        if (score < 2) {
            strength = 'Weak';
            color = '#ef4444';
        } else if (score < 4) {
            strength = 'Medium';
            color = '#f59e0b';
        } else {
            strength = 'Strong';
            color = '#10b981';
        }

        strengthEl.innerHTML = `
            <div class="strength-bar">
                <div class="strength-fill" style="width: ${(score / 5) * 100}%; background: ${color};"></div>
            </div>
            <span class="strength-text" style="color: ${color};">${strength}</span>
        `;
    }

    validatePasswordMatch() {
        const password = document.getElementById('password').value;
        const confirmPassword = document.getElementById('confirmPassword').value;
        const confirmEl = document.getElementById('confirmPassword');

        if (confirmPassword && password !== confirmPassword) {
            confirmEl.setCustomValidity('Passwords do not match');
            confirmEl.style.borderColor = '#ef4444';
        } else {
            confirmEl.setCustomValidity('');
            confirmEl.style.borderColor = '#d1d5db';
        }
    }

    validateEmail(email) {
        const emailEl = document.getElementById('email');
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        
        if (email && !emailRegex.test(email)) {
            emailEl.style.borderColor = '#ef4444';
        } else {
            emailEl.style.borderColor = '#d1d5db';
        }
    }

    async handleEmailSignup() {
        const email = document.getElementById('email').value;
        const password = document.getElementById('password').value;
        const confirmPassword = document.getElementById('confirmPassword').value;
        const terms = document.getElementById('terms').checked;

        if (this.isLoginMode) {
            // Login mode - only validate email and password
            if (!email || !password) {
                this.showToast('Please enter email and password', 'error');
                return;
            }
            await this.handleLogin(email, password);
        } else {
            // Signup mode - validate all fields
            if (!this.validateForm({ email, password, confirmPassword, terms })) {
                return;
            }
            await this.handleRegister(email, password);
        }
    }

    async handleLogin(email, password) {
        this.showLoading();

        try {
            const response = await fetch('/api/auth/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ email, password })
            });

            const data = await response.json();

            if (!response.ok) {
                throw new Error(data.error || 'Login failed');
            }

            localStorage.setItem('token', data.accessToken);
            localStorage.setItem('accessToken', data.accessToken);
            localStorage.setItem('refreshToken', data.refreshToken);
            localStorage.setItem('user', JSON.stringify(data.user));

            this.hideLoading();
            this.showToast('Welcome back!', 'success');

            setTimeout(() => {
                window.location.href = '/app';
            }, 1000);

        } catch (error) {
            this.hideLoading();
            this.showToast(error.message || 'Invalid credentials', 'error');
        }
    }

    async handleRegister(email, password) {
        this.showLoading();

        try {
            const response = await fetch('/api/auth/register', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    email,
                    password,
                    name: email.split('@')[0]
                })
            });

            const data = await response.json();

            if (!response.ok) {
                throw new Error(data.error || 'Registration failed');
            }

            localStorage.setItem('token', data.accessToken);
            localStorage.setItem('accessToken', data.accessToken);
            localStorage.setItem('refreshToken', data.refreshToken);
            localStorage.setItem('user', JSON.stringify(data.user));

            this.hideLoading();
            this.showToast('Account created successfully! Welcome!', 'success');

            setTimeout(() => {
                window.location.href = '/app';
            }, 1500);

        } catch (error) {
            this.hideLoading();
            this.showToast(error.message || 'Failed to create account', 'error');
        }
    }

    async handlePhoneSignup() {
        // Phone signup requires a real SMS OTP flow — not yet implemented.
        this.showToast('Phone sign-up is coming soon. Please use the Email tab for now.', 'warning');
    }

    validateForm({ email, password, confirmPassword, terms }) {
        if (!email || !password || !confirmPassword || !terms) {
            this.showToast('Please fill in all required fields', 'error');
            return false;
        }

        if (password !== confirmPassword) {
            this.showToast('Passwords do not match', 'error');
            return false;
        }

        if (password.length < 6) {
            this.showToast('Password must be at least 6 characters long', 'error');
            return false;
        }

        return true;
    }

    validatePhoneForm({ countryCode, phoneNumber, password, terms }) {
        if (!countryCode || !phoneNumber || !password || !terms) {
            this.showToast('Please fill in all required fields', 'error');
            return false;
        }

        if (password.length < 6) {
            this.showToast('Password must be at least 6 characters long', 'error');
            return false;
        }

        return true;
    }

    showVerificationModal(phoneNumber) {
        const modal = document.createElement('div');
        modal.className = 'verification-modal';
        modal.innerHTML = `
            <div class="modal-content">
                <h3>Verify Your Phone Number</h3>
                <p>We've sent a verification code to ${phoneNumber}</p>
                <div class="verification-input">
                    <input type="text" id="verificationCode" placeholder="Enter 6-digit code" maxlength="6">
                </div>
                <div class="modal-actions">
                    <button class="btn-secondary" onclick="this.closest('.verification-modal').remove()">Cancel</button>
                    <button class="btn-primary" onclick="authManager.verifyCode()">Verify</button>
                </div>
                <p class="resend-text">Didn't receive the code? <a href="#" class="link" onclick="authManager.resendCode()">Resend</a></p>
            </div>
        `;
        
        document.body.appendChild(modal);
        document.getElementById('verificationCode').focus();
    }

    async verifyCode() {
        const code = document.getElementById('verificationCode').value;
        
        if (code.length !== 6) {
            this.showToast('Please enter a 6-digit code', 'error');
            return;
        }

        try {
            // Simulate verification
            await new Promise(resolve => setTimeout(resolve, 1000));
            
            document.querySelector('.verification-modal').remove();
            this.showToast('Phone number verified! Account created successfully!', 'success');
            
            setTimeout(() => {
                window.location.href = '/app';
            }, 1500);
            
        } catch (error) {
            this.showToast('Invalid verification code', 'error');
        }
    }

    async resendCode() {
        this.showToast('Verification code sent!', 'success');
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

// Social login — not yet wired to real OAuth. Be honest with users.
function socialComingSoon(provider) {
    authManager.showToast(`${provider} sign-up is coming soon. Please use email for now.`, 'warning');
}
function signUpWithGoogle() { socialComingSoon('Google'); }
function signUpWithFacebook() { socialComingSoon('Facebook'); }
function signUpWithTwitter() { socialComingSoon('Twitter'); }
function signUpWithGithub() { socialComingSoon('GitHub'); }

// Initialize auth manager
const authManager = new AuthManager();

// Global toggle used by the page's Sign In / Create Account links
function switchToLogin() {
    authManager.toggleMode();
}

// Forgot password — uses the email already typed into the login form
async function forgotPassword() {
    const email = document.getElementById('email').value.trim();
    if (!email) {
        authManager.showToast('Enter your email address above first', 'warning');
        return;
    }
    try {
        await fetch('/api/auth/forgot-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email })
        });
        authManager.showToast('If that email exists, a reset link has been sent.', 'success');
    } catch (e) {
        authManager.showToast('Could not send reset email. Try again.', 'error');
    }
}
