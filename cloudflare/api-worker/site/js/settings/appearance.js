// ============================================
// APPEARANCE & ACCESSIBILITY - GLOBAL APPLICATION
// Reuses existing settings_api architecture, no duplicate system
// ============================================
(function() {
    const STORAGE_KEY = 'attendsync_appearance';
    const DEFAULTS = {
        appearance_text_size: 'default',
        appearance_density: 'comfortable',
        appearance_theme: 'light',
        appearance_eye_comfort: '0',
        appearance_reduce_motion: '0',
        appearance_high_contrast: '0'
    };

    function getStoredLocal() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) return JSON.parse(raw);
        } catch(e) {}
        return {};
    }

    function persistLocal(settings) {
        const toStore = {};
        Object.keys(DEFAULTS).forEach(function(k){
            if (settings[k] !== undefined) toStore[k] = settings[k];
        });
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(toStore)); } catch(e){}
    }

    function applyAppearance(settings) {
        const html = document.documentElement;
        // Text size
        html.classList.remove('text-small','text-large','text-xlarge');
        const ts = settings.appearance_text_size || DEFAULTS.appearance_text_size;
        if (ts === 'small') html.classList.add('text-small');
        else if (ts === 'large') html.classList.add('text-large');
        else if (ts === 'xlarge') html.classList.add('text-xlarge');
        // Density
        html.classList.remove('density-compact','density-comfortable');
        const dens = settings.appearance_density || DEFAULTS.appearance_density;
        if (dens === 'compact') html.classList.add('density-compact');
        else html.classList.add('density-comfortable');
        // Theme
        html.classList.remove('theme-light','theme-dark');
        let theme = settings.appearance_theme || DEFAULTS.appearance_theme;
        let resolved = theme;
        if (theme === 'system') {
            try {
                resolved = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
            } catch(e) { resolved = 'light'; }
        }
        html.classList.add('theme-' + resolved);
        html.setAttribute('data-theme', resolved);
        // Eye comfort
        html.classList.toggle('eye-comfort', settings.appearance_eye_comfort === '1' || settings.appearance_eye_comfort === 1 || settings.appearance_eye_comfort === true);
        // Reduce motion
        html.classList.toggle('reduce-motion', settings.appearance_reduce_motion === '1' || settings.appearance_reduce_motion === 1 || settings.appearance_reduce_motion === true);
        // High contrast
        html.classList.toggle('high-contrast', settings.appearance_high_contrast === '1' || settings.appearance_high_contrast === 1 || settings.appearance_high_contrast === true);
    }

    // Apply immediately from localStorage to avoid FOUC
    try { applyAppearance(Object.assign({}, DEFAULTS, getStoredLocal())); } catch(e){}

    // Listen for system theme changes when in system mode
    try {
        if (window.matchMedia) {
            window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function(){
                const stored = Object.assign({}, DEFAULTS, getStoredLocal());
                if (stored.appearance_theme === 'system') applyAppearance(stored);
            });
        }
    } catch(e){}

    // Fetch from server (source of truth) and sync - per-user for Teacher, global for Admin
    function fetchAndApply() {
        let isTeacher = false;
        let teacherKey = null;
        try {
            const u = JSON.parse(sessionStorage.getItem('currentUser') || '{}');
            if (u && u.role === 'Teacher' && u.id) { isTeacher = true; teacherKey = 'teacher_preferences_' + u.id; }
        } catch(e){}
        if (isTeacher) {
            // Teacher: per-user localStorage only, do not overwrite with global Admin settings
            try {
                const raw = localStorage.getItem(teacherKey) || localStorage.getItem('teacher_preferences');
                if (raw) {
                    const p = JSON.parse(raw);
                    const mapped = {
                        appearance_text_size: p.textSize || p.appearance_text_size || DEFAULTS.appearance_text_size,
                        appearance_density: p.density || p.appearance_density || DEFAULTS.appearance_density,
                        appearance_theme: p.theme || p.appearance_theme || DEFAULTS.appearance_theme,
                        appearance_eye_comfort: p.eyeComfort || p.appearance_eye_comfort || DEFAULTS.appearance_eye_comfort,
                        appearance_reduce_motion: p.reduceMotion || p.appearance_reduce_motion || DEFAULTS.appearance_reduce_motion,
                        appearance_high_contrast: p.highContrast || p.appearance_high_contrast || DEFAULTS.appearance_high_contrast
                    };
                    applyAppearance(mapped);
                    return;
                }
            } catch(e){}
            // Fallback to global if no teacher prefs
        }
        // Admin / fallback: Use existing settings_api, no duplicate system
        var role = '';
        try { role = (JSON.parse(sessionStorage.getItem('currentUser') || '{}').role || ''); } catch(e) {}
        if (role && role !== 'Administrator') {
            // Teachers/guards: apply local/default appearance without hitting admin-only endpoint.
            applyAppearance(Object.assign({}, DEFAULTS, getStoredLocal()));
            return;
        }
        fetch('backend/settings_api.php?action=get', {credentials:'include'})
            .then(function(r){ return r.json(); })
            .then(function(res){
                if (res && res.success && res.data) {
                    const server = {};
                    Object.keys(DEFAULTS).forEach(function(k){
                        if (res.data[k] !== undefined) server[k] = String(res.data[k]);
                    });
                    // Merge server over local, server is truth for Admin
                    const merged = Object.assign({}, DEFAULTS, getStoredLocal(), server);
                    persistLocal(merged);
                    applyAppearance(merged);
                }
            })
            .catch(function(){});
    }

    // Apply on DOM ready and after settings save
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', fetchAndApply);
    } else {
        fetchAndApply();
    }

    // Expose globally for admin-settings.js to reuse
    window.AttendSyncAppearance = {
        apply: applyAppearance,
        persistLocal: persistLocal,
        getStoredLocal: getStoredLocal,
        DEFAULTS: DEFAULTS,
        fetchAndApply: fetchAndApply
    };
})();
