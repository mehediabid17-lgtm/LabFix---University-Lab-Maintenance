import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getPool } from './index.js';
import {
  SEED_COMPLAINTS,
  SEED_COMPUTERS,
  SEED_LABS,
  SEED_NOTIFICATIONS,
} from '../lib/seed-data.js';
import {
  computeComputerStatusAfterComplaintChange,
  isValidRole,
  normalizeLabCode,
} from '../lib/labfix-logic.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let initPromise = null;
let memorySeqId = 10000;

function nextMemoryId() {
  memorySeqId += 1;
  return memorySeqId;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const expectedBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (expectedBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, derivedBuf);
}

function toSafeUserDto(row) {
  return {
    id: row.id,
    uid: row.uid,
    email: row.email,
    fullName: row.full_name ?? row.fullName,
    studentOrStaffId: row.student_or_staff_id ?? row.studentOrStaffId ?? '',
    department: row.department ?? 'CSE',
    role: row.role ?? 'student',
  };
}

function createMemoryStore() {
  return {
    users: new Map(),
    labs: SEED_LABS.map((lab) => ({ ...lab })),
    computers: SEED_COMPUTERS.map((pc) => ({ ...pc })),
    complaints: SEED_COMPLAINTS.map((item) => ({
      ...item,
      logs: item.logs.map((log) => ({ ...log })),
    })),
    notifications: SEED_NOTIFICATIONS.map((note) => ({ ...note })),
  };
}

const memoryStore = createMemoryStore();

function toIso(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

export async function ensureInitializedDatabase() {
  const pool = getPool();
  if (!pool) return;

  if (!initPromise) {
    initPromise = initializeMysql(pool).catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

async function initializeMysql(pool) {
  const schemaPath = path.resolve(__dirname, 'schema.sql');
  const ddl = fs.readFileSync(schemaPath, 'utf8');
  const statements = ddl
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const statement of statements) {
    await pool.query(statement);
  }

  const [pwCol] = await pool.query("SHOW COLUMNS FROM users LIKE 'password_hash'");
  if (pwCol.length === 0) {
    await pool.query('ALTER TABLE users ADD COLUMN password_hash VARCHAR(255) NULL AFTER role');
  }

  const [existingLabs] = await pool.query('SELECT id FROM laboratories LIMIT 1');
  if (existingLabs.length > 0) return;

  const labIdMap = new Map();
  for (const lab of SEED_LABS) {
    const [result] = await pool.execute(
      `INSERT IGNORE INTO laboratories (code, name, building, capacity, lead_technician_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        lab.code,
        lab.name,
        lab.building,
        lab.capacity,
        lab.leadTechnicianName,
        new Date(lab.createdAt),
      ],
    );
    if (result.insertId) {
      labIdMap.set(lab.id, result.insertId);
    } else {
      const [rows] = await pool.execute('SELECT id FROM laboratories WHERE code = ? LIMIT 1', [
        lab.code,
      ]);
      if (rows[0]) labIdMap.set(lab.id, rows[0].id);
    }
  }

  const pcIdMap = new Map();
  for (const pc of SEED_COMPUTERS) {
    const targetLabId = labIdMap.get(pc.labId);
    if (!targetLabId) continue;
    const [result] = await pool.execute(
      `INSERT IGNORE INTO computers (pc_code, lab_id, seat_label, cpu, ram, storage, os, qr_token, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        pc.pcCode,
        targetLabId,
        pc.seatLabel,
        pc.cpu,
        pc.ram,
        pc.storage,
        pc.os,
        pc.qrToken,
        pc.status,
        new Date(pc.createdAt),
      ],
    );
    if (result.insertId) {
      pcIdMap.set(pc.id, result.insertId);
    } else {
      const [rows] = await pool.execute('SELECT id FROM computers WHERE pc_code = ? LIMIT 1', [
        pc.pcCode,
      ]);
      if (rows[0]) pcIdMap.set(pc.id, rows[0].id);
    }
  }

  const complaintIdMap = new Map();
  for (const item of SEED_COMPLAINTS) {
    const targetLabId = labIdMap.get(item.labId);
    const targetPcId = pcIdMap.get(item.computerId);
    if (!targetLabId || !targetPcId) continue;

    const [result] = await pool.execute(
      `INSERT IGNORE INTO complaints (
         ticket_number, computer_id, lab_id, reporter_uid, reporter_name,
         reporter_student_id, category, priority, status, title, description,
         assigned_technician, resolution_summary, created_at, updated_at, resolved_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        item.ticketNumber,
        targetPcId,
        targetLabId,
        item.reporterUid,
        item.reporterName,
        item.reporterStudentId,
        item.category,
        item.priority,
        item.status,
        item.title,
        item.description,
        item.assignedTechnician,
        item.resolutionSummary,
        new Date(item.createdAt),
        new Date(item.updatedAt),
        item.resolvedAt ? new Date(item.resolvedAt) : null,
      ],
    );

    if (result.insertId) {
      complaintIdMap.set(item.id, result.insertId);
      for (const log of item.logs) {
        await pool.execute(
          `INSERT INTO maintenance_logs (complaint_id, author_name, author_role, action_type, message, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            result.insertId,
            log.authorName,
            log.authorRole,
            log.actionType,
            log.message,
            new Date(log.createdAt),
          ],
        );
      }
    }
  }

  for (const note of SEED_NOTIFICATIONS) {
    await pool.execute(
      `INSERT INTO notifications (recipient_role, recipient_uid, complaint_id, ticket_number, title, message, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        note.recipientRole,
        note.recipientUid,
        note.complaintId ? complaintIdMap.get(note.complaintId) ?? null : null,
        note.ticketNumber,
        note.title,
        note.message,
        Boolean(note.isRead),
        new Date(note.createdAt),
      ],
    );
  }
}

function deriveDefaultDisplayName(email) {
  const local = email.split('@')[0] || 'DIU Member';
  if (/^\d{3}-\d{2}-\d+$/.test(local)) {
    return `DIU Student (${local})`;
  }
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function deriveDefaultMemberId(email) {
  const local = email.split('@')[0] || '';
  if (/^\d{3}-\d{2}-\d+$/.test(local)) return local;
  return '';
}

export async function authenticateOrRegisterDiuUser({ email, password, role, fullName }) {
  const normalizedEmail = email.trim().toLowerCase();
  const safeRole = isValidRole(role) ? role : 'student';
  const uid = `diu-${normalizedEmail.replace(/[^a-z0-9]/g, '-')}`;
  const defaultName =
    typeof fullName === 'string' && fullName.trim()
      ? fullName.trim()
      : deriveDefaultDisplayName(normalizedEmail);
  const defaultMemberId = deriveDefaultMemberId(normalizedEmail);

  const pool = getPool();
  if (!pool) {
    const current = memoryStore.users.get(uid);
    if (current?.passwordHash) {
      if (!verifyPassword(password, current.passwordHash)) {
        const err = new Error('Incorrect password for this @diu.edu.bd account.');
        err.statusCode = 401;
        throw err;
      }
      const updated = {
        ...current,
        role: safeRole,
        fullName:
          typeof fullName === 'string' && fullName.trim() ? fullName.trim() : current.fullName,
      };
      memoryStore.users.set(uid, updated);
      return toSafeUserDto(updated);
    }

    const created = {
      id: current?.id ?? memoryStore.users.size + 1,
      uid,
      email: normalizedEmail,
      fullName: current?.fullName ?? defaultName,
      studentOrStaffId: current?.studentOrStaffId ?? defaultMemberId,
      department: current?.department ?? 'CSE',
      role: safeRole,
      passwordHash: hashPassword(password),
    };
    memoryStore.users.set(uid, created);
    return toSafeUserDto(created);
  }

  try {
    await ensureInitializedDatabase();
    const [existingRows] = await pool.execute('SELECT * FROM users WHERE uid = ? LIMIT 1', [uid]);
    const current = existingRows[0];

    if (current?.password_hash) {
      if (!verifyPassword(password, current.password_hash)) {
        const err = new Error('Incorrect password for this @diu.edu.bd account.');
        err.statusCode = 401;
        throw err;
      }
      const nextName =
        typeof fullName === 'string' && fullName.trim() ? fullName.trim() : current.full_name;
      await pool.execute('UPDATE users SET role = ?, full_name = ? WHERE uid = ?', [
        safeRole,
        nextName,
        uid,
      ]);
      const [rows] = await pool.execute('SELECT * FROM users WHERE uid = ? LIMIT 1', [uid]);
      return toSafeUserDto(rows[0]);
    }

    const passwordHash = hashPassword(password);
    const nextName = current?.full_name ?? defaultName;
    const nextMemberId = current?.student_or_staff_id ?? defaultMemberId;
    const nextDept = current?.department ?? 'CSE';

    await pool.execute(
      `INSERT INTO users (uid, email, full_name, student_or_staff_id, department, role, password_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         email = VALUES(email),
         full_name = VALUES(full_name),
         role = VALUES(role),
         password_hash = COALESCE(password_hash, VALUES(password_hash))`,
      [uid, normalizedEmail, nextName, nextMemberId, nextDept, safeRole, passwordHash],
    );

    const [rows] = await pool.execute('SELECT * FROM users WHERE uid = ? LIMIT 1', [uid]);
    return toSafeUserDto(rows[0]);
  } catch (error) {
    if (error && typeof error === 'object' && error.statusCode === 401) {
      throw error;
    }
    console.error('Database user auth failed:', error);
    throw new Error('Database operation failed. Please try again later.', { cause: error });
  }
}

export async function upsertUserProfile(input) {
  const pool = getPool();
  if (!pool) {
    const current = memoryStore.users.get(input.uid);
    const next = {
      id: current?.id ?? memoryStore.users.size + 1,
      uid: input.uid,
      email: input.email,
      fullName:
        input.fullName ?? current?.fullName ?? (input.email.split('@')[0] || 'LabFix User'),
      studentOrStaffId: input.studentOrStaffId ?? current?.studentOrStaffId ?? '',
      department: input.department ?? current?.department ?? 'CSE',
      role: input.role ?? current?.role ?? 'student',
      passwordHash: current?.passwordHash ?? null,
    };
    memoryStore.users.set(input.uid, next);
    return toSafeUserDto(next);
  }

  try {
    await ensureInitializedDatabase();
    const [existingRows] = await pool.execute('SELECT * FROM users WHERE uid = ? LIMIT 1', [
      input.uid,
    ]);
    const current = existingRows[0];
    const fullName =
      input.fullName ?? current?.full_name ?? (input.email.split('@')[0] || 'LabFix User');
    const studentOrStaffId = input.studentOrStaffId ?? current?.student_or_staff_id ?? '';
    const department = input.department ?? current?.department ?? 'CSE';
    const role = input.role ?? current?.role ?? 'student';

    await pool.execute(
      `INSERT INTO users (uid, email, full_name, student_or_staff_id, department, role)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         email = VALUES(email),
         full_name = VALUES(full_name),
         student_or_staff_id = VALUES(student_or_staff_id),
         department = VALUES(department),
         role = VALUES(role)`,
      [input.uid, input.email, fullName, studentOrStaffId, department, role],
    );

    const [rows] = await pool.execute('SELECT * FROM users WHERE uid = ? LIMIT 1', [input.uid]);
    return toSafeUserDto(rows[0]);
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Database operation failed. Please try again later.', { cause: error });
  }
}

export async function getWorkspaceState(userRole) {
  const pool = getPool();
  if (!pool) {
    const notifications = [...memoryStore.notifications]
      .filter((n) => !userRole || n.recipientRole === userRole)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return {
      labs: [...memoryStore.labs].sort((a, b) => a.code.localeCompare(b.code)),
      computers: [...memoryStore.computers].sort((a, b) => a.pcCode.localeCompare(b.pcCode)),
      complaints: [...memoryStore.complaints].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      ),
      notifications,
    };
  }

  try {
    await ensureInitializedDatabase();

    const notificationsQuery = userRole
      ? pool.execute('SELECT * FROM notifications WHERE recipient_role = ? ORDER BY created_at DESC', [
          userRole,
        ])
      : pool.query('SELECT * FROM notifications ORDER BY created_at DESC');

    const [[labRows], [pcRows], [complaintRows], [logRows], [notificationRows]] =
      await Promise.all([
        pool.query('SELECT * FROM laboratories ORDER BY code ASC'),
        pool.query('SELECT * FROM computers ORDER BY pc_code ASC'),
        pool.query('SELECT * FROM complaints ORDER BY created_at DESC'),
        pool.query('SELECT * FROM maintenance_logs ORDER BY created_at ASC'),
        notificationsQuery,
      ]);

    const logsByComplaint = new Map();
    for (const log of logRows) {
      const list = logsByComplaint.get(log.complaint_id) ?? [];
      list.push({
        id: log.id,
        complaintId: log.complaint_id,
        authorName: log.author_name,
        authorRole: log.author_role,
        actionType: log.action_type,
        message: log.message,
        createdAt: toIso(log.created_at),
      });
      logsByComplaint.set(log.complaint_id, list);
    }

    return {
      labs: labRows.map((l) => ({
        id: l.id,
        code: l.code,
        name: l.name,
        building: l.building,
        capacity: l.capacity,
        leadTechnicianName: l.lead_technician_name,
        createdAt: toIso(l.created_at),
      })),
      computers: pcRows.map((pc) => ({
        id: pc.id,
        pcCode: pc.pc_code,
        labId: pc.lab_id,
        seatLabel: pc.seat_label,
        cpu: pc.cpu,
        ram: pc.ram,
        storage: pc.storage,
        os: pc.os,
        qrToken: pc.qr_token,
        status: pc.status,
        createdAt: toIso(pc.created_at),
      })),
      complaints: complaintRows.map((c) => ({
        id: c.id,
        ticketNumber: c.ticket_number,
        computerId: c.computer_id,
        labId: c.lab_id,
        reporterUid: c.reporter_uid,
        reporterName: c.reporter_name,
        reporterStudentId: c.reporter_student_id,
        category: c.category,
        priority: c.priority,
        status: c.status,
        title: c.title,
        description: c.description,
        assignedTechnician: c.assigned_technician,
        resolutionSummary: c.resolution_summary,
        createdAt: toIso(c.created_at),
        updatedAt: toIso(c.updated_at),
        resolvedAt: toIso(c.resolved_at),
        logs: logsByComplaint.get(c.id) ?? [],
      })),
      notifications: notificationRows.map((n) => ({
        id: n.id,
        recipientRole: n.recipient_role,
        recipientUid: n.recipient_uid,
        complaintId: n.complaint_id,
        ticketNumber: n.ticket_number,
        title: n.title,
        message: n.message,
        isRead: Boolean(n.is_read),
        createdAt: toIso(n.created_at),
      })),
    };
  } catch (error) {
    console.error('Failed to load workspace state:', error);
    throw new Error('Failed to load workspace records.', { cause: error });
  }
}

export async function createLaboratory(input) {
  const pool = getPool();
  const code = normalizeLabCode(input.code);
  if (!code) {
    const err = new Error('Laboratory code is required.');
    err.statusCode = 400;
    throw err;
  }

  if (!pool) {
    if (memoryStore.labs.some((l) => normalizeLabCode(l.code) === code)) {
      const err = new Error('Could not create laboratory. Ensure the room code is unique.');
      err.statusCode = 409;
      throw err;
    }
    const lab = {
      id: Math.max(0, ...memoryStore.labs.map((l) => l.id)) + 1,
      code,
      name: input.name.trim(),
      building: input.building.trim(),
      capacity: input.capacity,
      leadTechnicianName: input.leadTechnicianName.trim(),
      createdAt: new Date().toISOString(),
    };
    memoryStore.labs.push(lab);
    return lab;
  }

  try {
    await ensureInitializedDatabase();
    const [result] = await pool.execute(
      `INSERT INTO laboratories (code, name, building, capacity, lead_technician_name)
       VALUES (?, ?, ?, ?, ?)`,
      [
        code,
        input.name.trim(),
        input.building.trim(),
        input.capacity,
        input.leadTechnicianName.trim(),
      ],
    );
    const [rows] = await pool.execute('SELECT * FROM laboratories WHERE id = ? LIMIT 1', [
      result.insertId,
    ]);
    const inserted = rows[0];
    return {
      id: inserted.id,
      code: inserted.code,
      name: inserted.name,
      building: inserted.building,
      capacity: inserted.capacity,
      leadTechnicianName: inserted.lead_technician_name,
      createdAt: toIso(inserted.created_at),
    };
  } catch (error) {
    console.error('Create laboratory failed:', error);
    const err = new Error('Could not create laboratory. Ensure the room code is unique.', {
      cause: error,
    });
    err.statusCode = 409;
    throw err;
  }
}

function extractBuildingFromLabCode(labCode) {
  const token = String(labCode || '')
    .trim()
    .toUpperCase()
    .split(/[\s\-–]+/)[0];
  return token || 'AB4';
}

function normalizePcNumber(pcNumber) {
  const digits = String(pcNumber || '')
    .trim()
    .toUpperCase()
    .replace(/^PC/i, '');
  return digits.padStart(2, '0');
}

function matchesPcSuffix(pcCode, targetSuffix) {
  if (!pcCode || !targetSuffix) return false;
  const escaped = targetSuffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[\\s-])${escaped}$`, 'i').test(pcCode.trim());
}

async function resolveLabForInput(pool, { labId, labCode }) {
  const cleanCode = normalizeLabCode(labCode);
  if (!pool) {
    if (cleanCode) {
      let lab = memoryStore.labs.find((l) => normalizeLabCode(l.code) === cleanCode);
      if (!lab) {
        lab = {
          id: Math.max(0, ...memoryStore.labs.map((l) => l.id)) + 1,
          code: cleanCode,
          name: `${cleanCode} Computer Lab`,
          building: extractBuildingFromLabCode(cleanCode),
          capacity: 30,
          leadTechnicianName: 'Mehedi Hasan Abid',
          createdAt: new Date().toISOString(),
        };
        memoryStore.labs.push(lab);
      }
      return lab;
    }
    return memoryStore.labs.find((l) => l.id === Number(labId)) ?? null;
  }

  if (cleanCode) {
    const [existingRows] = await pool.execute(
      'SELECT * FROM laboratories WHERE UPPER(code) = ? LIMIT 1',
      [cleanCode],
    );
    if (existingRows[0]) {
      return {
        id: existingRows[0].id,
        code: existingRows[0].code,
        name: existingRows[0].name,
        building: existingRows[0].building,
      };
    }
    const building = extractBuildingFromLabCode(cleanCode);
    const [insertRes] = await pool.execute(
      `INSERT INTO laboratories (code, name, building, capacity, lead_technician_name)
       VALUES (?, ?, ?, 30, 'Mehedi Hasan Abid')`,
      [cleanCode, `${cleanCode} Computer Lab`, building],
    );
    return {
      id: insertRes.insertId,
      code: cleanCode,
      name: `${cleanCode} Computer Lab`,
      building,
    };
  }

  const [rows] = await pool.execute('SELECT * FROM laboratories WHERE id = ? LIMIT 1', [
    Number(labId),
  ]);
  return rows[0]
    ? {
        id: rows[0].id,
        code: rows[0].code,
        name: rows[0].name,
        building: rows[0].building,
      }
    : null;
}

async function resolveComputerForInput(pool, lab, { computerId, pcNumber }) {
  const hasPcNumber = typeof pcNumber === 'string' && pcNumber.trim().length > 0;
  const paddedNum = hasPcNumber ? normalizePcNumber(pcNumber) : '';
  const targetSuffix = paddedNum ? `PC${paddedNum}` : '';

  if (!pool) {
    if (lab && targetSuffix) {
      let pc = memoryStore.computers.find(
        (c) => c.labId === lab.id && matchesPcSuffix(c.pcCode, targetSuffix),
      );
      if (!pc) {
        const pcCode = `${lab.code} - ${targetSuffix}`;
        pc = {
          id: Math.max(0, ...memoryStore.computers.map((c) => c.id)) + 1,
          pcCode,
          labId: lab.id,
          seatLabel: `Row A · Seat ${paddedNum}`,
          cpu: 'Intel Core i5-12400',
          ram: '16 GB DDR4',
          storage: '512 GB NVMe SSD',
          os: 'Windows 11 Pro / Ubuntu 22.04',
          qrToken: `LABFIX:${pcCode.replace(/\s+/g, '')}`,
          status: 'operational',
          createdAt: new Date().toISOString(),
        };
        memoryStore.computers.push(pc);
      }
      return pc;
    }
    return memoryStore.computers.find((c) => c.id === Number(computerId)) ?? null;
  }

  if (lab && targetSuffix) {
    const [labPcs] = await pool.execute('SELECT * FROM computers WHERE lab_id = ?', [lab.id]);
    const match = labPcs.find((c) => matchesPcSuffix(c.pc_code, targetSuffix));
    if (match) {
      return {
        id: match.id,
        pcCode: match.pc_code,
        labId: match.lab_id,
      };
    }
    const pcCode = `${lab.code} - ${targetSuffix}`;
    const qrToken = `LABFIX:${pcCode.replace(/\s+/g, '')}`;
    const [insertRes] = await pool.execute(
      `INSERT INTO computers (pc_code, lab_id, seat_label, cpu, ram, storage, os, qr_token, status)
       VALUES (?, ?, ?, 'Intel Core i5-12400', '16 GB DDR4', '512 GB NVMe SSD', 'Windows 11 Pro / Ubuntu 22.04', ?, 'operational')`,
      [pcCode, lab.id, `Row A · Seat ${paddedNum}`, qrToken],
    );
    return {
      id: insertRes.insertId,
      pcCode,
      labId: lab.id,
    };
  }

  const [pcRows] = await pool.execute('SELECT * FROM computers WHERE id = ? LIMIT 1', [
    Number(computerId),
  ]);
  return pcRows[0]
    ? {
        id: pcRows[0].id,
        pcCode: pcRows[0].pc_code,
        labId: pcRows[0].lab_id,
      }
    : null;
}

export async function createComputer(input) {
  const pool = getPool();
  if (!pool) {
    const lab = await resolveLabForInput(null, { labId: input.labId, labCode: input.labCode });
    if (!lab) {
      throw new Error('Could not find or create laboratory.');
    }
    const code = input.pcCode
      ? normalizeLabCode(input.pcCode)
      : `${lab.code} - PC${normalizePcNumber(input.pcNumber)}`;
    const qrToken = `LABFIX:${code.replace(/\s+/g, '')}`;
    if (
      memoryStore.computers.some(
        (pc) => pc.pcCode.toUpperCase() === code || pc.qrToken.toUpperCase() === qrToken,
      )
    ) {
      const err = new Error('Could not register workstation. Ensure the PC code is unique.');
      err.statusCode = 409;
      throw err;
    }
    const computer = {
      id: Math.max(0, ...memoryStore.computers.map((pc) => pc.id)) + 1,
      pcCode: code,
      labId: lab.id,
      seatLabel: input.seatLabel.trim(),
      cpu: input.cpu.trim(),
      ram: input.ram.trim(),
      storage: input.storage.trim(),
      os: input.os.trim(),
      qrToken,
      status: 'operational',
      createdAt: new Date().toISOString(),
    };
    memoryStore.computers.push(computer);
    return computer;
  }

  try {
    await ensureInitializedDatabase();
    const lab = await resolveLabForInput(pool, { labId: input.labId, labCode: input.labCode });
    if (!lab) {
      throw new Error('Could not find or create laboratory.');
    }
    const code = input.pcCode
      ? normalizeLabCode(input.pcCode)
      : `${lab.code} - PC${normalizePcNumber(input.pcNumber)}`;
    const qrToken = `LABFIX:${code.replace(/\s+/g, '')}`;
    const [result] = await pool.execute(
      `INSERT INTO computers (pc_code, lab_id, seat_label, cpu, ram, storage, os, qr_token, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        code,
        lab.id,
        input.seatLabel.trim(),
        input.cpu.trim(),
        input.ram.trim(),
        input.storage.trim(),
        input.os.trim(),
        qrToken,
        'operational',
      ],
    );
    const [rows] = await pool.execute('SELECT * FROM computers WHERE id = ? LIMIT 1', [
      result.insertId,
    ]);
    const inserted = rows[0];
    return {
      id: inserted.id,
      pcCode: inserted.pc_code,
      labId: inserted.lab_id,
      seatLabel: inserted.seat_label,
      cpu: inserted.cpu,
      ram: inserted.ram,
      storage: inserted.storage,
      os: inserted.os,
      qrToken: inserted.qr_token,
      status: inserted.status,
      createdAt: toIso(inserted.created_at),
    };
  } catch (error) {
    console.error('Create computer failed:', error);
    const err = new Error('Could not register workstation. Ensure the PC code is unique.', {
      cause: error,
    });
    err.statusCode = 409;
    throw err;
  }
}

async function syncComputerStatusFromDb(pool, computerId) {
  const [rows] = await pool.execute('SELECT status FROM complaints WHERE computer_id = ?', [
    computerId,
  ]);
  const nextStatus = computeComputerStatusAfterComplaintChange(
    rows.map((r) => ({ status: r.status })),
  );
  await pool.execute('UPDATE computers SET status = ? WHERE id = ?', [nextStatus, computerId]);
}

export async function createComplaint(input) {
  const pool = getPool();
  if (!pool) {
    const lab = await resolveLabForInput(null, { labId: input.labId, labCode: input.labCode });
    if (!lab) {
      throw new Error('Laboratory could not be resolved.');
    }
    const pcRow = await resolveComputerForInput(null, lab, {
      computerId: input.computerId,
      pcNumber: input.pcNumber,
    });
    if (!pcRow) {
      throw new Error('Workstation could not be resolved.');
    }
    const nextId = Math.max(0, ...memoryStore.complaints.map((c) => c.id)) + 1;
    const ticketNumber = `LF-${1000 + nextId}`;
    const nowIso = new Date().toISOString();
    const created = {
      id: nextId,
      ticketNumber,
      computerId: pcRow.id,
      labId: lab.id,
      reporterUid: input.reporterUid,
      reporterName: input.reporterName.trim(),
      reporterStudentId: input.reporterStudentId.trim(),
      category: input.category,
      priority: input.priority,
      status: 'pending',
      title: input.title.trim(),
      description: input.description.trim(),
      assignedTechnician: null,
      resolutionSummary: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      resolvedAt: null,
      logs: [
        {
          id: nextMemoryId(),
          complaintId: nextId,
          authorName: input.reporterName.trim(),
          authorRole: 'student',
          actionType: 'reported',
          message: `Issue submitted via Student Portal for ${pcRow.pcCode}.`,
          createdAt: nowIso,
        },
      ],
    };
    memoryStore.complaints.unshift(created);
    pcRow.status = computeComputerStatusAfterComplaintChange(
      memoryStore.complaints.filter((c) => c.computerId === pcRow.id),
    );
    memoryStore.notifications.unshift({
      id: nextMemoryId(),
      recipientRole: 'admin',
      recipientUid: null,
      complaintId: created.id,
      ticketNumber: created.ticketNumber,
      title: `New ${created.priority} complaint`,
      message: `${pcRow.pcCode}: ${created.title}`,
      isRead: false,
      createdAt: nowIso,
    });
    return created;
  }

  try {
    await ensureInitializedDatabase();
    const lab = await resolveLabForInput(pool, { labId: input.labId, labCode: input.labCode });
    if (!lab) {
      throw new Error('Laboratory could not be resolved.');
    }
    const pcRow = await resolveComputerForInput(pool, lab, {
      computerId: input.computerId,
      pcNumber: input.pcNumber,
    });
    if (!pcRow) {
      throw new Error('Workstation could not be resolved.');
    }

    const [maxRows] = await pool.query(
      "SELECT COALESCE(MAX(CAST(SUBSTRING(ticket_number, 4) AS UNSIGNED)), 1000) AS maxNum FROM complaints WHERE ticket_number LIKE 'LF-%'",
    );
    const nextNum = Math.max(1000, Number(maxRows[0]?.maxNum ?? 1000)) + 1;
    const ticketNumber = `LF-${nextNum}`;

    const [result] = await pool.execute(
      `INSERT INTO complaints (
         ticket_number, computer_id, lab_id, reporter_uid, reporter_name,
         reporter_student_id, category, priority, status, title, description
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      [
        ticketNumber,
        pcRow.id,
        lab.id,
        input.reporterUid,
        input.reporterName.trim(),
        input.reporterStudentId.trim(),
        input.category,
        input.priority,
        input.title.trim(),
        input.description.trim(),
      ],
    );

    const complaintId = result.insertId;
    const [logResult] = await pool.execute(
      `INSERT INTO maintenance_logs (complaint_id, author_name, author_role, action_type, message)
       VALUES (?, ?, 'student', 'reported', ?)`,
      [
        complaintId,
        input.reporterName.trim(),
        `Issue submitted via Student Portal for ${pcRow.pcCode}.`,
      ],
    );

    await syncComputerStatusFromDb(pool, pcRow.id);

    await pool.execute(
      `INSERT INTO notifications (recipient_role, recipient_uid, complaint_id, ticket_number, title, message, is_read)
       VALUES ('admin', NULL, ?, ?, ?, ?, FALSE)`,
      [
        complaintId,
        ticketNumber,
        `New ${input.priority} complaint`,
        `${pcRow.pcCode}: ${input.title.trim()}`,
      ],
    );

    const [[inserted]] = await Promise.all([
      pool.execute('SELECT * FROM complaints WHERE id = ? LIMIT 1', [complaintId]),
    ]);
    const row = inserted[0];
    const [logRows] = await pool.execute(
      'SELECT * FROM maintenance_logs WHERE id = ? LIMIT 1',
      [logResult.insertId],
    );
    const logRow = logRows[0];

    return {
      id: row.id,
      ticketNumber: row.ticket_number,
      computerId: row.computer_id,
      labId: row.lab_id,
      reporterUid: row.reporter_uid,
      reporterName: row.reporter_name,
      reporterStudentId: row.reporter_student_id,
      category: row.category,
      priority: row.priority,
      status: row.status,
      title: row.title,
      description: row.description,
      assignedTechnician: row.assigned_technician,
      resolutionSummary: row.resolution_summary,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
      resolvedAt: toIso(row.resolved_at),
      logs: [
        {
          id: logRow.id,
          complaintId: logRow.complaint_id,
          authorName: logRow.author_name,
          authorRole: logRow.author_role,
          actionType: logRow.action_type,
          message: logRow.message,
          createdAt: toIso(logRow.created_at),
        },
      ],
    };
  } catch (error) {
    console.error('Create complaint failed:', error);
    throw new Error('Could not submit complaint. Please try again.', { cause: error });
  }
}

export async function updateComplaint(complaintId, updates) {
  const pool = getPool();
  if (!pool) {
    const existing = memoryStore.complaints.find((c) => c.id === complaintId);
    if (!existing) {
      const err = new Error('Complaint not found.');
      err.statusCode = 404;
      throw err;
    }
    const nowIso = new Date().toISOString();
    const addedLogs = [];

    if (
      updates.assignedTechnician !== undefined &&
      updates.assignedTechnician !== existing.assignedTechnician
    ) {
      addedLogs.push({
        id: nextMemoryId(),
        complaintId,
        authorName: updates.actorName,
        authorRole: updates.actorRole,
        actionType: 'assigned',
        message: updates.assignedTechnician
          ? `Assigned to ${updates.assignedTechnician}.`
          : 'Unassigned technician.',
        createdAt: nowIso,
      });
      if (updates.assignedTechnician) {
        memoryStore.notifications.unshift(
          {
            id: nextMemoryId(),
            recipientRole: 'technician',
            recipientUid: null,
            complaintId,
            ticketNumber: existing.ticketNumber,
            title: `Task assigned (${existing.ticketNumber})`,
            message: `Assigned to ${updates.assignedTechnician}: ${existing.title}`,
            isRead: false,
            createdAt: nowIso,
          },
          {
            id: nextMemoryId(),
            recipientRole: 'student',
            recipientUid: existing.reporterUid,
            complaintId,
            ticketNumber: existing.ticketNumber,
            title: 'Technician assigned',
            message: `${updates.assignedTechnician} was assigned to your ticket ${existing.ticketNumber}.`,
            isRead: false,
            createdAt: nowIso,
          },
        );
      }
    }

    if (updates.priority && updates.priority !== existing.priority) {
      addedLogs.push({
        id: nextMemoryId(),
        complaintId,
        authorName: updates.actorName,
        authorRole: updates.actorRole,
        actionType: 'priority_changed',
        message: `Priority updated from ${existing.priority} to ${updates.priority}.`,
        createdAt: nowIso,
      });
    }

    if (updates.status && updates.status !== existing.status) {
      const isResolved = updates.status === 'resolved';
      addedLogs.push({
        id: nextMemoryId(),
        complaintId,
        authorName: updates.actorName,
        authorRole: updates.actorRole,
        actionType: isResolved ? 'resolved' : 'status_updated',
        message: isResolved
          ? updates.resolutionSummary?.trim() || 'Marked issue as resolved.'
          : `Status changed to ${updates.status.replace('_', ' ')}.`,
        createdAt: nowIso,
      });
      memoryStore.notifications.unshift({
        id: nextMemoryId(),
        recipientRole: 'student',
        recipientUid: existing.reporterUid,
        complaintId,
        ticketNumber: existing.ticketNumber,
        title: isResolved ? 'Issue resolved' : 'Repair status updated',
        message: isResolved
          ? `${existing.ticketNumber} has been resolved: ${updates.resolutionSummary?.trim() || existing.title}`
          : `${existing.ticketNumber} is now ${updates.status.replace('_', ' ')}.`,
        isRead: false,
        createdAt: nowIso,
      });
    }

    if (updates.comment && updates.comment.trim()) {
      const cleanComment = updates.comment.trim();
      addedLogs.push({
        id: nextMemoryId(),
        complaintId,
        authorName: updates.actorName,
        authorRole: updates.actorRole,
        actionType: 'comment',
        message: cleanComment,
        createdAt: nowIso,
      });
      if (updates.actorRole === 'student') {
        memoryStore.notifications.unshift({
          id: nextMemoryId(),
          recipientRole: 'admin',
          recipientUid: null,
          complaintId,
          ticketNumber: existing.ticketNumber,
          title: 'Student follow-up note',
          message: `${updates.actorName} commented on ${existing.ticketNumber}: ${cleanComment}`,
          isRead: false,
          createdAt: nowIso,
        });
        if (existing.assignedTechnician) {
          memoryStore.notifications.unshift({
            id: nextMemoryId(),
            recipientRole: 'technician',
            recipientUid: null,
            complaintId,
            ticketNumber: existing.ticketNumber,
            title: 'Student follow-up note',
            message: `${updates.actorName} commented on ${existing.ticketNumber}: ${cleanComment}`,
            isRead: false,
            createdAt: nowIso,
          });
        }
      } else {
        memoryStore.notifications.unshift({
          id: nextMemoryId(),
          recipientRole: 'student',
          recipientUid: existing.reporterUid,
          complaintId,
          ticketNumber: existing.ticketNumber,
          title: 'New repair comment',
          message: `${updates.actorName} commented on ${existing.ticketNumber}: ${cleanComment}`,
          isRead: false,
          createdAt: nowIso,
        });
      }
    }

    const nextStatus = updates.status ?? existing.status;
    existing.priority = updates.priority ?? existing.priority;
    existing.status = nextStatus;
    existing.assignedTechnician =
      updates.assignedTechnician !== undefined
        ? updates.assignedTechnician
        : existing.assignedTechnician;
    existing.resolutionSummary =
      updates.resolutionSummary !== undefined
        ? updates.resolutionSummary
        : existing.resolutionSummary;
    existing.updatedAt = nowIso;
    existing.resolvedAt =
      nextStatus === 'resolved'
        ? existing.resolvedAt ?? nowIso
        : nextStatus === 'pending' || nextStatus === 'in_progress'
          ? null
          : existing.resolvedAt;
    existing.logs.push(...addedLogs);

    const pc = memoryStore.computers.find((item) => item.id === existing.computerId);
    if (pc) {
      pc.status = computeComputerStatusAfterComplaintChange(
        memoryStore.complaints.filter((c) => c.computerId === pc.id),
      );
    }
    return;
  }

  try {
    await ensureInitializedDatabase();
    const [existingRows] = await pool.execute('SELECT * FROM complaints WHERE id = ? LIMIT 1', [
      complaintId,
    ]);
    const existing = existingRows[0];
    if (!existing) {
      const err = new Error('Complaint not found.');
      err.statusCode = 404;
      throw err;
    }

    const nextStatus = updates.status ?? existing.status;
    const nextPriority = updates.priority ?? existing.priority;
    const nextTech =
      updates.assignedTechnician !== undefined
        ? updates.assignedTechnician
        : existing.assigned_technician;
    const nextResolution =
      updates.resolutionSummary !== undefined
        ? updates.resolutionSummary
        : existing.resolution_summary;

    const resolvedAt =
      nextStatus === 'resolved'
        ? existing.resolved_at ?? new Date()
        : nextStatus === 'pending' || nextStatus === 'in_progress'
          ? null
          : existing.resolved_at;

    await pool.execute(
      `UPDATE complaints
       SET priority = ?, status = ?, assigned_technician = ?, resolution_summary = ?, updated_at = NOW(), resolved_at = ?
       WHERE id = ?`,
      [nextPriority, nextStatus, nextTech, nextResolution, resolvedAt, complaintId],
    );

    const logMessages = [];

    if (
      updates.assignedTechnician !== undefined &&
      updates.assignedTechnician !== existing.assigned_technician
    ) {
      logMessages.push({
        actionType: 'assigned',
        message: updates.assignedTechnician
          ? `Assigned to ${updates.assignedTechnician}.`
          : 'Unassigned technician.',
      });
      if (updates.assignedTechnician) {
        await pool.execute(
          `INSERT INTO notifications (recipient_role, recipient_uid, complaint_id, ticket_number, title, message, is_read)
           VALUES ('technician', NULL, ?, ?, ?, ?, FALSE)`,
          [
            complaintId,
            existing.ticket_number,
            `Task assigned (${existing.ticket_number})`,
            `Assigned to ${updates.assignedTechnician}: ${existing.title}`,
          ],
        );
        await pool.execute(
          `INSERT INTO notifications (recipient_role, recipient_uid, complaint_id, ticket_number, title, message, is_read)
           VALUES ('student', ?, ?, ?, 'Technician assigned', ?, FALSE)`,
          [
            existing.reporter_uid,
            complaintId,
            existing.ticket_number,
            `${updates.assignedTechnician} was assigned to your ticket ${existing.ticket_number}.`,
          ],
        );
      }
    }

    if (updates.priority && updates.priority !== existing.priority) {
      logMessages.push({
        actionType: 'priority_changed',
        message: `Priority updated from ${existing.priority} to ${updates.priority}.`,
      });
    }

    if (updates.status && updates.status !== existing.status) {
      const isResolved = updates.status === 'resolved';
      logMessages.push({
        actionType: isResolved ? 'resolved' : 'status_updated',
        message: isResolved
          ? updates.resolutionSummary?.trim() || 'Marked issue as resolved.'
          : `Status changed to ${updates.status.replace('_', ' ')}.`,
      });

      await pool.execute(
        `INSERT INTO notifications (recipient_role, recipient_uid, complaint_id, ticket_number, title, message, is_read)
         VALUES ('student', ?, ?, ?, ?, ?, FALSE)`,
        [
          existing.reporter_uid,
          complaintId,
          existing.ticket_number,
          isResolved ? 'Issue resolved' : 'Repair status updated',
          isResolved
            ? `${existing.ticket_number} has been resolved: ${updates.resolutionSummary?.trim() || existing.title}`
            : `${existing.ticket_number} is now ${updates.status.replace('_', ' ')}.`,
        ],
      );
    }

    if (updates.comment && updates.comment.trim()) {
      const cleanComment = updates.comment.trim();
      logMessages.push({
        actionType: 'comment',
        message: cleanComment,
      });
      if (updates.actorRole === 'student') {
        await pool.execute(
          `INSERT INTO notifications (recipient_role, recipient_uid, complaint_id, ticket_number, title, message, is_read)
           VALUES ('admin', NULL, ?, ?, 'Student follow-up note', ?, FALSE)`,
          [
            complaintId,
            existing.ticket_number,
            `${updates.actorName} commented on ${existing.ticket_number}: ${cleanComment}`,
          ],
        );
        if (existing.assigned_technician) {
          await pool.execute(
            `INSERT INTO notifications (recipient_role, recipient_uid, complaint_id, ticket_number, title, message, is_read)
             VALUES ('technician', NULL, ?, ?, 'Student follow-up note', ?, FALSE)`,
            [
              complaintId,
              existing.ticket_number,
              `${updates.actorName} commented on ${existing.ticket_number}: ${cleanComment}`,
            ],
          );
        }
      } else {
        await pool.execute(
          `INSERT INTO notifications (recipient_role, recipient_uid, complaint_id, ticket_number, title, message, is_read)
           VALUES ('student', ?, ?, ?, 'New repair comment', ?, FALSE)`,
          [
            existing.reporter_uid,
            complaintId,
            existing.ticket_number,
            `${updates.actorName} commented on ${existing.ticket_number}: ${cleanComment}`,
          ],
        );
      }
    }

    for (const entry of logMessages) {
      await pool.execute(
        `INSERT INTO maintenance_logs (complaint_id, author_name, author_role, action_type, message)
         VALUES (?, ?, ?, ?, ?)`,
        [complaintId, updates.actorName, updates.actorRole, entry.actionType, entry.message],
      );
    }

    await syncComputerStatusFromDb(pool, existing.computer_id);
  } catch (error) {
    if (error && typeof error === 'object' && error.statusCode === 404) {
      throw error;
    }
    console.error('Update complaint failed:', error);
    throw new Error('Could not update complaint.', { cause: error });
  }
}

export async function markNotificationsRead(notificationId, userRole) {
  const pool = getPool();
  if (!pool) {
    for (const note of memoryStore.notifications) {
      if (userRole && note.recipientRole !== userRole) continue;
      if (notificationId === undefined || note.id === notificationId) {
        note.isRead = true;
      }
    }
    return;
  }

  try {
    await ensureInitializedDatabase();
    if (notificationId !== undefined && userRole) {
      await pool.execute(
        'UPDATE notifications SET is_read = TRUE WHERE id = ? AND recipient_role = ?',
        [notificationId, userRole],
      );
    } else if (notificationId !== undefined) {
      await pool.execute('UPDATE notifications SET is_read = TRUE WHERE id = ?', [notificationId]);
    } else if (userRole) {
      await pool.execute('UPDATE notifications SET is_read = TRUE WHERE recipient_role = ?', [
        userRole,
      ]);
    } else {
      await pool.query('UPDATE notifications SET is_read = TRUE');
    }
  } catch (error) {
    console.error('Failed to mark notifications read:', error);
    throw new Error('Could not update notifications.', { cause: error });
  }
}
