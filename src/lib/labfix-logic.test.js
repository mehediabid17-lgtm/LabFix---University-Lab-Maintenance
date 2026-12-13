import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeComputerStatusAfterComplaintChange,
  computeLabAnalytics,
  deriveIdFromEmail,
  deriveNameFromEmail,
  filterComplaints,
  generateQrMatrix,
  isAllowedDiuEmail,
  isValidRole,
  normalizeLabCode,
  resolveComputerByQrInput,
  validateComplaintSubmission,
  validateComputerForm,
  validateLabForm,
  validateLoginForm,
} from './labfix-logic.js';
import { SEED_COMPLAINTS, SEED_COMPUTERS, SEED_LABS } from './seed-data.js';

test('isAllowedDiuEmail accepts only valid @diu.edu.bd addresses', () => {
  assert.equal(isAllowedDiuEmail('251-35-118@diu.edu.bd'), true);
  assert.equal(isAllowedDiuEmail('  Abid@DIU.EDU.BD  '), true);

  assert.equal(isAllowedDiuEmail('student@gmail.com'), false);
  assert.equal(isAllowedDiuEmail('user@notdiu.edu.bd'), false);
  assert.equal(isAllowedDiuEmail('user@diu.edu.bd.evil.com'), false);
  assert.equal(isAllowedDiuEmail('user@sub.diu.edu.bd'), false);
  assert.equal(isAllowedDiuEmail('@diu.edu.bd'), false);
  assert.equal(isAllowedDiuEmail('bad user@diu.edu.bd'), false);
  assert.equal(isAllowedDiuEmail('a@b@diu.edu.bd'), false);
  assert.equal(isAllowedDiuEmail(''), false);
  assert.equal(isAllowedDiuEmail(null), false);
});

test('validateLoginForm enforces @diu.edu.bd email, password length, and valid role', () => {
  assert.equal(isValidRole('student'), true);
  assert.equal(isValidRole('admin'), true);
  assert.equal(isValidRole('technician'), true);
  assert.equal(isValidRole('superadmin'), false);

  const nonDiu = validateLoginForm({
    email: 'student@gmail.com',
    password: 'password123',
    role: 'student',
  });
  assert.equal(nonDiu.valid, false);
  assert.ok(nonDiu.errors.email);

  const shortPw = validateLoginForm({
    email: '251-35-118@diu.edu.bd',
    password: '123',
    role: 'admin',
  });
  assert.equal(shortPw.valid, false);
  assert.ok(shortPw.errors.password);

  const badRole = validateLoginForm({
    email: '251-35-118@diu.edu.bd',
    password: 'password123',
    role: 'guest',
  });
  assert.equal(badRole.valid, false);
  assert.ok(badRole.errors.role);

  const ok = validateLoginForm({
    email: '  251-35-118@DIU.EDU.BD ',
    password: 'secret123',
    role: 'technician',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.normalizedEmail, '251-35-118@diu.edu.bd');
});

test('validateComplaintSubmission rejects missing required fields with clear messages', () => {
  const result = validateComplaintSubmission({
    labId: '',
    computerId: '',
    category: '',
    priority: 'medium',
    title: 'Hi',
    description: 'Broken',
    reporterName: '',
    reporterStudentId: '',
  });

  assert.equal(result.valid, false);
  assert.ok(result.errors.labId);
  assert.ok(result.errors.computerId);
  assert.ok(result.errors.category);
  assert.ok(result.errors.title);
  assert.ok(result.errors.description);
  assert.ok(result.errors.reporterName);
  assert.ok(result.errors.reporterStudentId);
});

test('validateComplaintSubmission passes when all required fields are valid', () => {
  const result = validateComplaintSubmission({
    labId: 1,
    computerId: 4,
    category: 'Hardware Malfunction',
    priority: 'high',
    title: 'Display flickers after boot',
    description: 'Monitor loses HDMI signal every 30 seconds during CodeBlocks lab exercise.',
    reporterName: 'Mehedi Hasan Abid',
    reporterStudentId: '251-35-118',
  });

  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, {});

  const textLabResult = validateComplaintSubmission({
    labCode: 'AB4 611',
    pcNumber: '05',
    category: 'Hardware Malfunction',
    priority: 'medium',
    title: 'No display output on monitor',
    description: 'Monitor stays blank after powering on workstation PC05 in AB4 611.',
    reporterName: 'Mehedi Hasan Abid',
    reporterStudentId: '251-35-118',
  });

  assert.equal(textLabResult.valid, true);
  assert.deepEqual(textLabResult.errors, {});
});

test('resolveComputerByQrInput matches QR tokens and plain PC codes case-insensitively', () => {
  const byToken = resolveComputerByQrInput(SEED_COMPUTERS, 'labfix:ab1-101-pc04');
  assert.equal(byToken?.pcCode, 'AB1 - 101 - PC04');

  const byCode = resolveComputerByQrInput(SEED_COMPUTERS, 'ab2-204-pc02');
  assert.equal(byCode?.pcCode, 'AB2 - 204 - PC02');

  const missing = resolveComputerByQrInput(SEED_COMPUTERS, 'UNKNOWN-PC99');
  assert.equal(missing, null);
});

test('computeComputerStatusAfterComplaintChange prioritizes in_progress over pending and operational', () => {
  assert.equal(computeComputerStatusAfterComplaintChange([]), 'operational');
  assert.equal(
    computeComputerStatusAfterComplaintChange([{ status: 'resolved' }]),
    'operational',
  );
  assert.equal(
    computeComputerStatusAfterComplaintChange([
      { status: 'resolved' },
      { status: 'pending' },
    ]),
    'issue_reported',
  );
  assert.equal(
    computeComputerStatusAfterComplaintChange([
      { status: 'pending' },
      { status: 'in_progress' },
    ]),
    'under_maintenance',
  );
});

test('filterComplaints filters by status, lab, and search query', () => {
  const pcMap = new Map(SEED_COMPUTERS.map((pc) => [pc.id, pc]));
  const labMap = new Map(SEED_LABS.map((lab) => [lab.id, lab]));

  const pendingOnly = filterComplaints(
    SEED_COMPLAINTS,
    {
      search: '',
      labId: 'all',
      status: 'pending',
      priority: 'all',
      category: 'all',
      assignedTechnician: 'all',
    },
    pcMap,
    labMap,
  );

  assert.ok(pendingOnly.length > 0);
  assert.ok(pendingOnly.every((c) => c.status === 'pending'));

  const searchMatches = filterComplaints(
    SEED_COMPLAINTS,
    {
      search: 'AB1 - 101 - PC04',
      labId: 'all',
      status: 'all',
      priority: 'all',
      category: 'all',
      assignedTechnician: 'all',
    },
    pcMap,
    labMap,
  );
  assert.ok(searchMatches.length >= 1);

  const labQueryMatches = filterComplaints(
    SEED_COMPLAINTS,
    {
      search: '',
      labId: 'all',
      labQuery: 'AB2 - 204',
      status: 'all',
      priority: 'all',
      category: 'all',
      assignedTechnician: 'all',
    },
    pcMap,
    labMap,
  );
  assert.ok(labQueryMatches.length >= 1);
});

test('computeLabAnalytics aggregates counts accurately across labs and categories', () => {
  const analytics = computeLabAnalytics(SEED_LABS, SEED_COMPUTERS, SEED_COMPLAINTS);

  assert.equal(analytics.totalComplaints, SEED_COMPLAINTS.length);
  assert.equal(
    analytics.pendingCount + analytics.inProgressCount + analytics.resolvedCount,
    analytics.totalComplaints,
  );
  assert.equal(analytics.totalPcs, SEED_COMPUTERS.length);
  assert.equal(analytics.byLab.length, SEED_LABS.length);
});

test('validateLabForm prevents duplicate room codes', () => {
  const duplicate = validateLabForm(
    {
      code: 'AB1 - 101',
      name: 'Duplicate Lab',
      capacity: 30,
      leadTechnicianName: 'Supranto Kermaker',
    },
    SEED_LABS,
  );

  assert.equal(duplicate.valid, false);
  assert.ok(duplicate.errors.code);
});

test('generateQrMatrix produces deterministic 21x21 matrix with finder corners', () => {
  const m1 = generateQrMatrix('LABFIX:DIU-L101-PC01');
  const m2 = generateQrMatrix('LABFIX:DIU-L101-PC01');
  const m3 = generateQrMatrix('LABFIX:DIU-L101-PC02');

  assert.equal(m1.length, 21);
  assert.equal(m1[0].length, 21);
  assert.deepEqual(m1, m2);
  assert.notDeepEqual(m1, m3);
  assert.equal(m1[0][0], true);
  assert.equal(m1[3][3], true);
  assert.equal(generateQrMatrix(null).length, 21);
});

test('normalizeLabCode collapses spaces and handles non-strings safely', () => {
  assert.equal(normalizeLabCode('  ab4   611  '), 'AB4 611');
  assert.equal(normalizeLabCode(null), '');

  const dup = validateLabForm(
    {
      code: '  ab1 -   101 ',
      name: 'Duplicate Lab',
      capacity: 30,
      leadTechnicianName: 'Supranto Kermaker',
    },
    SEED_LABS,
  );
  assert.equal(dup.valid, false);
  assert.ok(dup.errors.code);
});

test('validateComplaintSubmission and resolveComputerByQrInput safely handle null/non-string inputs', () => {
  const res = validateComplaintSubmission(null);
  assert.equal(res.valid, false);
  assert.ok(res.errors.labId);
  assert.ok(res.errors.computerId);
  assert.ok(res.errors.category);
  assert.ok(res.errors.reporterName);
  assert.ok(res.errors.reporterStudentId);

  assert.equal(resolveComputerByQrInput(SEED_COMPUTERS, null), null);
  assert.equal(resolveComputerByQrInput(null, 'AB1-101-PC04'), null);
});

test('validateComputerForm blocks duplicate QR tokens across spaced/hyphenated lab variants', () => {
  const dupPc = validateComputerForm(
    {
      pcNumber: '01',
      labCode: 'AB1-101',
      seatLabel: 'Row A Seat 01',
      cpu: 'Core i5',
      ram: '16 GB',
      storage: '512 GB',
      os: 'Windows 11',
    },
    SEED_COMPUTERS,
  );
  assert.equal(dupPc.valid, false);
  assert.ok(dupPc.errors.pcCode);
});

test('filterComplaints safely defaults omitted filter keys', () => {
  const pcMap = new Map(SEED_COMPUTERS.map((pc) => [pc.id, pc]));
  const labMap = new Map(SEED_LABS.map((lab) => [lab.id, lab]));
  const all = filterComplaints(SEED_COMPLAINTS, {}, pcMap, labMap);
  assert.equal(all.length, SEED_COMPLAINTS.length);
});

test('deriveNameFromEmail and deriveIdFromEmail extract display names and IDs from DIU emails', () => {
  assert.equal(deriveNameFromEmail('mehedi.hasan@diu.edu.bd'), 'Mehedi Hasan');
  assert.equal(deriveNameFromEmail('supranto_kermaker17@diu.edu.bd'), 'Supranto Kermaker');
  assert.equal(deriveNameFromEmail('abid251-35-118@diu.edu.bd'), 'Abid');
  assert.equal(deriveIdFromEmail('abid251-35-118@diu.edu.bd'), '251-35-118');
  assert.equal(deriveNameFromEmail('251-35-118@diu.edu.bd'), 'DIU Student (251-35-118)');
  assert.equal(deriveIdFromEmail('251-35-118@diu.edu.bd'), '251-35-118');
});
