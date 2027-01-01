// ============================================
// SETTINGS CORE & NOTIFICATION MODULE
// ============================================

var isSaving = false;
var settingsData = {};

function showSettingsNotification(message, type = 'success', duration) {
    const normType = (type === 'error' || type === 'danger') ? 'danger' : type;
    if (typeof window.showToast === 'function') {
        window.showToast(message, normType, duration);
        return;
    }
    if (typeof window.showNotification === 'function') {
        window.showNotification(message, normType, duration);
        return;
    }
    if (window.ModalUI) {
        window.ModalUI[normType === 'danger' ? 'error' : normType === 'warning' ? 'warning' : normType === 'info' ? 'info' : 'success'](
            { title: 'Notification', message: String(message), actions: [{ label: 'OK', variant: 'primary', value: true, autofocus: true }] }
        );
        return;
    }
    alert(message);
}

function setupSettingsNavigation() {
    console.log(' Setting up settings navigation...');
    
    const navItems = document.querySelectorAll('.settings-nav-item');
    const sections = document.querySelectorAll('.settings-section');
    
    navItems.forEach(item => {
        item.addEventListener('click', function(e) {
            e.preventDefault();
            
            const targetSectionId = this.getAttribute('data-section');
            if (!targetSectionId) return;
            
            navItems.forEach(nav => nav.classList.remove('active'));
            this.classList.add('active');
            
            sections.forEach(section => {
                section.style.display = 'none';
            });
            
            const targetSection = document.getElementById(targetSectionId);
            if (targetSection) {
                targetSection.style.display = 'block';
                console.log(` Switched to section: ${targetSectionId}`);
            }
        });
    });
}

// showNotification: canonical implementation lives in js/core/ui.js (single
// owner). This module previously hijacked the global with a settings-styled
// notifier, which broke toast rendering on every other page.

// Expose globally
window.showSettingsNotification = showSettingsNotification;
window.setupSettingsNavigation = setupSettingsNavigation;
