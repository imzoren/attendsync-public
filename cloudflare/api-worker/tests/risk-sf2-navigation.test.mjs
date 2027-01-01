import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const risk = readFileSync('site/js/risk/risk-management.js', 'utf8');
const attendance = readFileSync('site/js/attendance/attendance.js', 'utf8');
const css = readFileSync('site/css/attendance/attendance.css', 'utf8');

test('navigateToSF2ForStudent validates a missing student id', () => {
    const start = risk.indexOf('function navigateToSF2ForStudent');
    assert.ok(start >= 0);
    const block = risk.slice(start, start + 2000);
    assert.match(block, /studentId === undefined \|\| studentId === null \|\| studentId === '' \|\| studentId === 0/);
    assert.match(block, /Unable to open attendance: student ID is missing/);
});

test('navigateToSF2ForStudent stores the exact student id and class context', () => {
    const start = risk.indexOf('function navigateToSF2ForStudent');
    const block = risk.slice(start, start + 2000);
    assert.match(block, /sf2HighlightStudentId/);
    assert.match(block, /sf2HighlightGrade/);
    assert.match(block, /sf2HighlightSection/);
    assert.match(block, /sf2HighlightStudentName/);
    assert.match(block, /loadPage\('consolidated'\)/);
});

test('risk student links pass the student name through to navigation', () => {
    assert.match(risk, /riskJsStr\(name\)/);
});

test('highlightStudentFromRisk clears any previous highlight', () => {
    const start = attendance.indexOf('function highlightStudentFromRisk');
    assert.ok(start >= 0);
    const block = attendance.slice(start, start + 7000);
    assert.match(block, /sf2-student-highlight/);
    assert.match(block, /classList\.remove\('sf2-student-highlight'\)/);
});

test('highlightStudentFromRisk scrolls the actual table scroll container', () => {
    const start = attendance.indexOf('function highlightStudentFromRisk');
    const block = attendance.slice(start, start + 7000);
    assert.match(block, /closest\('\.table-scroll-official'\)/);
    assert.match(block, /container\.scrollTo/);
    assert.match(block, /headerHeight/);
});

test('highlightStudentFromRisk waits for the target row to render', () => {
    const start = attendance.indexOf('function highlightStudentFromRisk');
    const block = attendance.slice(start, start + 7000);
    assert.match(block, /maxAttempts/);
    assert.match(block, /setTimeout\(tryHighlight/);
});

test('highlightStudentFromRisk shows a message when the student is not found', () => {
    const start = attendance.indexOf('function highlightStudentFromRisk');
    const block = attendance.slice(start, start + 7000);
    assert.match(block, /was not found in the selected grade\/section/);
    assert.match(block, /showNotification/);
});

test('sf2 highlight uses the maroon and golden AttendSync theme', () => {
    assert.match(css, /#fef3c7/);
    assert.match(css, /#7A0F14/);
    assert.match(css, /sf2HighlightFade/);
});

test('sf2 highlight is applied to sticky cells so it is not covered', () => {
    assert.match(css, /tr\.sf2-student-highlight > td\.col-name/);
    assert.match(css, /tr\.sf2-student-highlight > td\.col-id/);
});