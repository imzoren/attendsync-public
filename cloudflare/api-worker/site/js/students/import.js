/**
 * AttendSync - Student Import Module Orchestrator
 * Refactored in Phase 2F for decomposition and encapsulation.
 * 
 * @version 6.0
 */

// ============================================
// IMPORT NAMESPACE & STATE
// ============================================

window.AttendSync = window.AttendSync || {};
window.AttendSync.Students = window.AttendSync.Students || {};
window.AttendSync.Students.import = {
    state: {
        recentImportsInterval: null,
        recentImportsLastCount: 0,
        pendingErrors: [],
        pendingErrorsLoading: false
    },
    ui: {},
    admin: {},
    teacher: {},
    errors: {},
    recent: {}
};

// Legacy getters for backward compatibility with inline HTML and other modules
Object.defineProperties(window, {
    recentImportsInterval: { get: () => AttendSync.Students.import.state.recentImportsInterval, set: (v) => AttendSync.Students.import.state.recentImportsInterval = v },
    recentImportsLastCount: { get: () => AttendSync.Students.import.state.recentImportsLastCount, set: (v) => AttendSync.Students.import.state.recentImportsLastCount = v },
    pendingErrors: { get: () => AttendSync.Students.import.state.pendingErrors, set: (v) => AttendSync.Students.import.state.pendingErrors = v },
    pendingErrorsLoading: { get: () => AttendSync.Students.import.state.pendingErrorsLoading, set: (v) => AttendSync.Students.import.state.pendingErrorsLoading = v }
});

console.log(' import.js orchestrator loaded');
