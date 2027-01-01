// ============================================
// SCHOOL BRANDING - GLOBAL DYNAMIC IDENTITY
// Single authoritative source of truth for school identity
// Loaded from Settings -> School via settings_api.php
// ============================================
(function() {
    // Guard against duplicate initialization if this script is loaded more than once.
    if (window.__attendSyncSchoolBrandingInitialized) return;
    window.__attendSyncSchoolBrandingInitialized = true;
    const CACHE_KEY = 'attendsync_school_config';
    const DEFAULTS = {
        school_name: 'School Name',
        school_id: '',
        school_address: '',
        school_contact: '',
        school_logo: 'assets/school-logo.png'
    };

    function getBackendUrl() {
        if (typeof APP !== 'undefined' && APP.BACKEND) {
            return APP.BACKEND;
        }
        return 'backend/';
    }

    function applySchoolConfig(config) {
        if (!config) return;
        const name = (config.school_name && config.school_name.trim()) ? config.school_name.trim() : DEFAULTS.school_name;
        const schoolId = config.school_id || '';
        const address = config.school_address || '';
        const contact = config.school_contact || '';
        const logo = config.school_logo || DEFAULTS.school_logo;

        // 1. Update elements with explicit [data-school-name]
        document.querySelectorAll('[data-school-name]').forEach(function(el) {
            el.textContent = name;
        });

        // 2. Update all sidebar brand text (.brand-text)
        document.querySelectorAll('.brand-text').forEach(function(el) {
            el.textContent = name;
        });

        // 3. Update dashboard hero subtitle (.hero-subtitle)
        document.querySelectorAll('.hero-subtitle').forEach(function(el) {
            el.textContent = name;
        });

        // 4. Update standard school name classes & displays
        document.querySelectorAll('.school-name, #schoolNameDisplay').forEach(function(el) {
            el.textContent = name;
        });

        // 5. Update attendance sheet & SF2 elements
        document.querySelectorAll('.sheet-school, #sf2PrintSchoolName').forEach(function(el) {
            el.textContent = name;
        });

        // 6. Update school ID displays
        document.querySelectorAll('[data-school-id]').forEach(function(el) {
            if (schoolId) {
                el.textContent = 'School ID No. ' + schoolId;
            }
        });

        // 7. Update all school logo images
        document.querySelectorAll('img[data-school-logo], img.school-logo, #asSchoolLogoPreview').forEach(function(img) {
            if (logo && logo !== 'assets/school-logo.png') {
                img.src = logo;
                img.onerror = function() { this.src = 'assets/school-logo.png'; };
            }
        });

        // 8. Update contact & address displays
        const maskedContact = contact ? contact.replace(/(\d{3})\d+(\d{2})/, '$1*******$2') : '';
        document.querySelectorAll('[data-school-contact]').forEach(function(el) {
            el.textContent = contact;
            el.title = contact;
        });
        document.querySelectorAll('[data-school-contact-masked]').forEach(function(el) {
            el.textContent = maskedContact || contact;
        });
        document.querySelectorAll('[data-school-address]').forEach(function(el) {
            el.textContent = address;
        });

        // 9. Update footer school name displays
        document.querySelectorAll('[data-school-footer]').forEach(function(el) {
            el.textContent = name;
        });
        document.querySelectorAll('.dashboard-footer div:first-child').forEach(function(el) {
            if (name && name !== 'School Name') {
                el.innerHTML = `<strong> ${new Date().getFullYear()} ${escapeHtml(name)}.</strong> All rights reserved.`;
            }
        });
        document.querySelectorAll('.footer-bar').forEach(function(el) {
            if (name && name !== 'School Name') {
                el.innerHTML = `${escapeHtml(name)} &bull; QR Attendance Monitoring System`;
            }
        });

        // 10. Update document title dynamically
        if (document.title && name && name !== 'School Name') {
            if (document.title.includes('Login')) {
                document.title = 'Login  ' + name;
            } else if (document.title.includes('Guard Monitoring')) {
                document.title = 'Guard Monitoring  ' + name;
            } else {
                document.title = name + '  Attendance System';
            }
        }

        // Update browser favicon from configured school logo
        try {
            var faviconHref = logo;
            if (faviconHref && !/^(https?:|data:|blob:|\/)/i.test(faviconHref)) {
                faviconHref = getBackendUrl().replace(/backend\/$/, '') + faviconHref;
            }
            if (faviconHref && faviconHref !== 'assets/school-logo.png') {
                // only swap when a custom logo is configured
                var link = document.querySelector('link[rel~="icon"]');
                if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); }
                link.type = 'image/png';
                link.href = faviconHref;
            }
        } catch (e) {}

        // Store in localStorage cache
        try {
            localStorage.setItem(CACHE_KEY, JSON.stringify({
                school_name: name,
                school_id: schoolId,
                school_address: address,
                school_contact: contact,
                school_logo: logo,
                division: config.division || '',
                district: config.district || '',
                region: config.region || '',
                principal_name: config.principal_name || ''
            }));
        } catch (e) {}
    }

    function fetchSchoolConfig() {
        // 1. Instant populate from cache if present
        try {
            const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
            if (cached && cached.school_name) {
                applySchoolConfig(cached);
            }
        } catch (e) {}

        // 2. Fetch fresh config. Teachers/guards should not hit admin-only settings endpoint.
        var role = '';
        try { role = (JSON.parse(sessionStorage.getItem('currentUser') || '{}').role || ''); } catch(e) {}
        if (role && role !== 'Administrator') {
            return fetchPublicConfig();
        }
        fetch(getBackendUrl() + 'settings_api.php?action=get', { credentials: 'include' })
            .then(function(r) {
                if (r.status === 401 || r.status === 403) {
                    // Not logged in  fall back to public endpoint
                    return fetchPublicConfig();
                }
                return r.json();
            })
            .then(function(res) {
                if (res && res.success && res.data) {
                    const cfg = {
                        school_name: res.data.school_name,
                        school_id: res.data.school_id,
                        division: res.data.division,
                        district: res.data.district,
                        region: res.data.region,
                        principal_name: res.data.principal_name,
                        school_address: res.data.school_address,
                        school_contact: res.data.school_contact,
                        school_logo: res.data.school_logo
                    };
                    applySchoolConfig(cfg);
                }
            })
            .catch(function(err) {
                console.warn('School branding fetch failed, using cached/default values:', err);
            });
    }

    function fetchPublicConfig() {
        return fetch(getBackendUrl() + 'school_config_public.php', { credentials: 'omit' })
            .then(function(r) { return r.json(); })
            .catch(function() {
                return { success: false };
            });
    }

    // Public API & Accessors
    window.AttendSyncSchool = {
        refresh: fetchSchoolConfig,
        apply: function() {
            try {
                const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
                if (cached && cached.school_name) {
                    applySchoolConfig(cached);
                    return;
                }
            } catch (e) {}
            fetchSchoolConfig();
        },
        getSchoolName: function() {
            try {
                const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
                return (cached.school_name && cached.school_name.trim()) ? cached.school_name.trim() : DEFAULTS.school_name;
            } catch (e) {
                return DEFAULTS.school_name;
            }
        },
        getSchoolId: function() {
            try {
                const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
                return cached.school_id || '';
            } catch (e) {
                return '';
            }
        },
        getSchoolLogo: function() {
            try {
                const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
                return cached.school_logo || DEFAULTS.school_logo;
            } catch (e) {
                return DEFAULTS.school_logo;
            }
        },
        getConfig: function() {
            try {
                return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
            } catch (e) {
                return {};
            }
        }
    };

    // Global shorthand accessors
    window.getSchoolName = window.AttendSyncSchool.getSchoolName;
    window.getSchoolLogo = window.AttendSyncSchool.getSchoolLogo;

    // Apply on DOM ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', fetchSchoolConfig);
    } else {
        fetchSchoolConfig();
    }

    // Re-apply on router hash change
    window.addEventListener('hashchange', function() {
        if (window.AttendSyncSchool) window.AttendSyncSchool.apply();
    });

    // Periodic check every 5 minutes for multi-tab sync. Hidden tabs do not
    // trigger a fetch, and the handle is stored so duplicate timers cannot accumulate.
    if (window._schoolBrandingInterval) {
        clearInterval(window._schoolBrandingInterval);
        window._schoolBrandingInterval = null;
    }
    window._schoolBrandingInterval = setInterval(function() {
        if (document.hidden) return;
        fetchSchoolConfig();
    }, 300000);
})();
