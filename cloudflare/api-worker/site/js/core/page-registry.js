// ============================================
// PAGE REGISTRY
// ============================================

window.PAGE_REGISTRY = {
    'dashboard': {
        title: 'Dashboard',
        init: () => {
            if (typeof initializeDashboardPage === 'function') {
                initializeDashboardPage();
            } else {
                throw new Error("initializeDashboardPage is not defined");
            }
        },
        cleanup: () => {
            if (typeof stopAutoRefresh === 'function') stopAutoRefresh();
        }
    },
    'students': {
        title: 'Students',
        init: () => {
            if (typeof initializeStudentsPage === 'function') {
                initializeStudentsPage();
            } else {
                throw new Error("initializeStudentsPage is not defined");
            }
        },
        cleanup: () => {
            if (typeof stopLiveRecentImports === 'function') stopLiveRecentImports();
        }
    },
    'fingerprint': {
        title: 'QR Scanner',
        init: () => {
            if (typeof bindTeacherClassData === 'function') bindTeacherClassData();
            // initFingerprintModule fully rebinds on every entry (SPA fix).
            if (typeof window.initFingerprintModule === 'function') {
                window.initFingerprintModule({ mode: "fingerprint" });
            } else {
                throw new Error("initFingerprintModule is not defined");
            }
        },
        cleanup: () => {
            if (typeof saveCameraState === 'function') {
                saveCameraState();
            }
            // Full teardown: camera, scanner instance, auto-refresh interval,
            // and module init flag (rebound on next entry).
            if (typeof window.cleanupScanner === 'function') {
                window.cleanupScanner();
            } else if (typeof window.destroyScanner === 'function') {
                window.destroyScanner();
            }
        }
    },
    'consolidated': {
        title: 'Record',
        init: () => {
            if (typeof initAttendancePage === 'function') {
                initAttendancePage();
            } else {
                throw new Error("initAttendancePage is not defined");
            }
            // Wire the SF2 Reset modal (export function initSf2Reset is defined in records/sf2-reset.js)
            if (typeof window.initSf2Reset === 'function') {
                window.initSf2Reset();
            }
        },
        cleanup: () => {
            // SPA LIFECYCLE: never leave orphaned attendance modals/overlays.
            // All of them live in the body-level #attendance-modal-root and
            // survive page-content wipes, so each must be explicitly closed;
            // state resets and nodes are re-adopted fresh on next entry.
            if (typeof closeQuickPopover === 'function') closeQuickPopover();
            if (typeof closeTeacherModal === 'function') closeTeacherModal();
            if (typeof closeDailyActionsModal === 'function') closeDailyActionsModal();
        }
    },
    'reports': {
        title: 'Reports',
        init: () => {
            if (typeof initializeReportsPage === 'function') {
                initializeReportsPage();
            } else {
                throw new Error("initializeReportsPage is not defined");
            }
        },
        cleanup: () => {
            if (typeof window.stopReportsInterval === 'function') window.stopReportsInterval();
        }
    },
    'users': {
        title: 'Users',
        init: () => {
            if (typeof initUsersPage === 'function') {
                initUsersPage();
            } else {
                throw new Error("initUsersPage is not defined");
            }
        }
    },
    'admin-settings': {
        title: 'Settings',
        init: () => {
            if (typeof initAdminSettings === 'function') {
                initAdminSettings();
            } else {
                throw new Error("initAdminSettings is not defined");
            }
        }
    },
    'teacher-settings': {
        title: 'Settings',
        init: () => {
            if (typeof initTeacherSettings === 'function') {
                initTeacherSettings();
            } else {
                throw new Error("initTeacherSettings is not defined");
            }
        }
    },
    'teacher-qr-scanner': {
        title: 'QR Scanner',
        init: () => {
            if (typeof bindTeacherClassData === 'function') bindTeacherClassData();
            if (typeof window.initFingerprintModule === 'function') {
                window.initFingerprintModule({ mode: "teacher-qr" });
            } else {
                throw new Error("initFingerprintModule is not defined");
            }
        },
        cleanup: () => {
            if (typeof saveCameraState === 'function') {
                saveCameraState();
            }
            if (typeof window.cleanupScanner === 'function') {
                window.cleanupScanner();
            } else if (typeof window.destroyScanner === 'function') {
                window.destroyScanner();
            }
        }
    },
    'register-student': {
        title: 'Register Student',
        init: () => {
            if (typeof initRegisterStudent === 'function') {
                initRegisterStudent();
            } else {
                throw new Error("initRegisterStudent is not defined");
            }
        },
        cleanup: () => {
            // Register pages embed a Recent Imports table with its own interval.
            if (typeof stopLiveRecentImports === 'function') stopLiveRecentImports();
        }
    },
    'teacher-register': {
        title: 'Register',
        init: () => {
            // Set teacher class display first
            var userData = sessionStorage.getItem('currentUser');
            if (userData) {
                try {
                    var user = JSON.parse(userData);
                    var gradeDisplay = document.getElementById('teacherGradeDisplay');
                    var sectionDisplay = document.getElementById('teacherSectionDisplay');
                    var gradeHidden = document.getElementById('grade');
                    var sectionHidden = document.getElementById('section');
                    var classBanner = document.getElementById('teacherClassDisplay');
                    
                    if (gradeDisplay && user.grade) gradeDisplay.textContent = user.grade;
                    if (sectionDisplay && user.section) sectionDisplay.textContent = user.section;
                    if (gradeHidden && user.grade) gradeHidden.value = user.grade;
                    if (sectionHidden && user.section) sectionHidden.value = user.section;
                    if (classBanner && user.grade && user.section) {
                        classBanner.textContent = 'Grade ' + user.grade + '  Section ' + user.section;
                    }
                } catch (e) {
                    console.error('Error setting teacher class:', e);
                }
            }
            
            if (typeof initRegisterStudent === 'function') {
                initRegisterStudent();
            } else {
                throw new Error("initRegisterStudent is not defined");
            }
        },
        cleanup: () => {
            // Register pages embed a Recent Imports table with its own interval.
            if (typeof stopLiveRecentImports === 'function') stopLiveRecentImports();
        }
    },
    'messages': {
        title: 'Messages',
        init: () => {
            initMessagesPage();
        }
    },
    'teacher-messages': {
        title: 'Messages',
        init: () => {
            var userData = sessionStorage.getItem('currentUser');
            if (userData) {
                try {
                    var user = JSON.parse(userData);
                    var gradeDisplay = document.getElementById('teacherGradeDisplay');
                    var sectionDisplay = document.getElementById('teacherSectionDisplay');
                    var classDisplay = document.getElementById('teacherClassDisplay');
                    
                    if (gradeDisplay && user.grade) gradeDisplay.textContent = user.grade;
                    if (sectionDisplay && user.section) sectionDisplay.textContent = user.section;
                    if (classDisplay && user.grade && user.section) {
                        classDisplay.textContent = 'Grade ' + user.grade + '  Section ' + user.section;
                    }
                } catch (e) {
                    console.error('Error setting teacher class:', e);
                }
            }
            initMessagesPage();
        }
    },
    'risk-management': {
        title: 'Risk Management',
        init: () => {
            if (typeof initRiskManagement === 'function') {
                initRiskManagement();
            } else {
                console.error('initRiskManagement is not defined');
            }
        },
        cleanup: () => {}
    }
};

function initMessagesPage() {
    if (typeof window.loadModalStudents === 'function') {
        window.modalSelectedStudent = null;
        window.modalStudents = [];
        window.modalFilteredStudents = [];
        window.modalIsSending = false;
        
        if (typeof window.resetMessagesUI === 'function') {
            window.resetMessagesUI();
        } else {
            var recipient = document.getElementById('modalRecipient');
            if (recipient) recipient.innerHTML = '<span class="text-muted" style="font-size:0.85rem;">Select a student from the list</span>';
            var sendBtn = document.getElementById('modalSendBtn');
            if (sendBtn) sendBtn.disabled = true;
            var messageContent = document.getElementById('modalMessageContent');
            if (messageContent) messageContent.value = '';
            
            if (typeof window.updateModalCharCount === 'function') window.updateModalCharCount();
            if (typeof window.updateModalPreview === 'function') window.updateModalPreview();
        }
        
        window.loadModalStudents();
        if (typeof setupMessagesPageEvents === 'function') {
            setupMessagesPageEvents();
        }
    } else {
        var listContainer = document.getElementById('modalStudentList');
        if (listContainer) {
            listContainer.innerHTML = `
                <div class="text-center text-danger py-4">
                    <i class="bi bi-exclamation-triangle" style="font-size:1.5rem;"></i>
                    <div style="font-size:0.85rem;">Telegram module not loaded. Please refresh.</div>
                </div>
            `;
        }
        throw new Error("telegram.js functions not loaded");
    }
}
