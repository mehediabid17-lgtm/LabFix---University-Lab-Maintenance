import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { requireAuth, requireRole, signSessionToken } from './src/middleware/auth.js';
import {
  ALLOWED_SIGNIN_DOMAIN,
  COMPLAINT_PRIORITIES,
  COMPLAINT_STATUSES,
  PROBLEM_CATEGORIES,
  isAllowedDiuEmail,
  isValidRole,
  normalizeLabCode,
  validateLoginForm,
} from './src/lib/labfix-logic.js';
import {
  authenticateOrRegisterDiuUser,
  createComplaint,
  createComputer,
  createLaboratory,
  getWorkspaceState,
  markNotificationsRead,
  updateComplaint,
  upsertUserProfile,
} from './src/db/repository.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getBodyObject(req) {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
}

function asTrimmedString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function getErrorStatus(error, fallback = 500) {
  if (error && typeof error === 'object' && Number.isInteger(error.statusCode)) {
    return error.statusCode;
  }
  return fallback;
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json());

  // Authenticated profile sync & workspace routes (MySQL)
  app.post('/api/auth/session', async (req, res) => {
    try {
      const body = getBodyObject(req);
      const email = asTrimmedString(body.email).toLowerCase();
      const password = typeof body.password === 'string' ? body.password : '';
      const role = body.role;
      const fullName = typeof body.fullName === 'string' ? body.fullName : undefined;

      if (!isAllowedDiuEmail(email)) {
        res.status(403).json({
          error: `Only @${ALLOWED_SIGNIN_DOMAIN} university email addresses are allowed to sign in.`,
        });
        return;
      }

      const validation = validateLoginForm({ email, password, role });
      if (!validation.valid) {
        const firstError =
          validation.errors.email || validation.errors.password || validation.errors.role;
        res.status(400).json({ error: firstError || 'Invalid sign-in details.' });
        return;
      }

      const user = await authenticateOrRegisterDiuUser({
        email: validation.normalizedEmail,
        password,
        role,
        fullName,
      });

      const token = signSessionToken({
        uid: user.uid,
        email: user.email,
        name: user.fullName,
        role: user.role,
      });
      res.json({ token, user });
    } catch (error) {
      const status = getErrorStatus(error, 500);
      const message = error instanceof Error ? error.message : 'Failed to create session';
      res.status(status).json({ error: message });
    }
  });

  app.get('/api/auth/me', requireAuth, async (req, res) => {
    try {
      const uid = req.user.uid;
      const email = req.user.email ?? '';
      const fullName =
        typeof req.user.name === 'string' && req.user.name.trim()
          ? req.user.name
          : email.split('@')[0] || 'LabFix User';
      const role = isValidRole(req.user.role) ? req.user.role : 'student';
      const user = await upsertUserProfile({ uid, email, fullName, role });
      res.json({ user });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load profile';
      res.status(500).json({ error: message });
    }
  });

  app.put('/api/auth/profile', requireAuth, async (req, res) => {
    try {
      const body = getBodyObject(req);
      const uid = req.user.uid;
      const email = req.user.email ?? '';
      const fullName = asTrimmedString(body.fullName);
      const studentOrStaffId = asTrimmedString(body.studentOrStaffId);
      const department = asTrimmedString(body.department) || 'CSE';

      if (!fullName) {
        res.status(400).json({ error: 'Full name is required.' });
        return;
      }

      const user = await upsertUserProfile({
        uid,
        email,
        fullName,
        studentOrStaffId,
        department,
        role: req.user.role,
      });
      res.json({ user });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to save profile';
      res.status(getErrorStatus(error, 500)).json({ error: message });
    }
  });

  app.get('/api/workspace', requireAuth, async (req, res) => {
    try {
      const uid = req.user.uid;
      const email = req.user.email ?? '';
      const fullName =
        typeof req.user.name === 'string' && req.user.name.trim()
          ? req.user.name
          : email.split('@')[0] || 'LabFix User';
      const role = isValidRole(req.user.role) ? req.user.role : 'student';
      const user = await upsertUserProfile({ uid, email, fullName, role });
      const workspace = await getWorkspaceState(role);
      res.json({ user, ...workspace });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load workspace';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/labs', requireAuth, requireRole('admin'), async (req, res) => {
    try {
      const body = getBodyObject(req);
      const code = normalizeLabCode(body.code);
      const name = asTrimmedString(body.name);
      const building = asTrimmedString(body.building);
      const leadTechnicianName = asTrimmedString(body.leadTechnicianName);
      const parsedCapacity = body.capacity === undefined ? 30 : Number(body.capacity);

      if (!code || name.length < 3 || !building || !leadTechnicianName) {
        res.status(400).json({ error: 'All laboratory fields are required.' });
        return;
      }
      if (!Number.isInteger(parsedCapacity) || parsedCapacity < 1 || parsedCapacity > 200) {
        res.status(400).json({ error: 'Laboratory capacity must be between 1 and 200.' });
        return;
      }

      const lab = await createLaboratory({
        code,
        name,
        building,
        capacity: parsedCapacity,
        leadTechnicianName,
      });
      res.status(201).json({ lab });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create laboratory';
      res.status(getErrorStatus(error, 500)).json({ error: message });
    }
  });

  app.post('/api/computers', requireAuth, requireRole('admin'), async (req, res) => {
    try {
      const body = getBodyObject(req);
      const pcCode = asTrimmedString(body.pcCode);
      const pcNumber = asTrimmedString(body.pcNumber);
      const labCode = normalizeLabCode(body.labCode);
      const parsedLabId = body.labId !== undefined && body.labId !== '' ? Number(body.labId) : undefined;
      const seatLabel = asTrimmedString(body.seatLabel);
      const cpu = asTrimmedString(body.cpu);
      const ram = asTrimmedString(body.ram);
      const storage = asTrimmedString(body.storage);
      const os = asTrimmedString(body.os);

      if (
        (!pcCode && !pcNumber) ||
        (!Number.isFinite(parsedLabId) && !labCode) ||
        !seatLabel ||
        !cpu ||
        !ram ||
        !storage ||
        !os
      ) {
        res.status(400).json({ error: 'All computer specification fields are required.' });
        return;
      }

      const computer = await createComputer({
        pcCode: pcCode || undefined,
        pcNumber: pcNumber || undefined,
        labId: Number.isFinite(parsedLabId) ? parsedLabId : undefined,
        labCode: labCode || undefined,
        seatLabel,
        cpu,
        ram,
        storage,
        os,
      });
      res.status(201).json({ computer });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to register computer';
      res.status(getErrorStatus(error, 500)).json({ error: message });
    }
  });

  app.post('/api/complaints', requireAuth, requireRole('student'), async (req, res) => {
    try {
      const body = getBodyObject(req);
      const computerId =
        body.computerId !== undefined && body.computerId !== '' ? Number(body.computerId) : undefined;
      const labId = body.labId !== undefined && body.labId !== '' ? Number(body.labId) : undefined;
      const labCode = normalizeLabCode(body.labCode);
      const pcNumber = asTrimmedString(body.pcNumber);
      const reporterName = asTrimmedString(body.reporterName);
      const reporterStudentId = asTrimmedString(body.reporterStudentId);
      const category = asTrimmedString(body.category);
      const priority = body.priority === undefined ? 'medium' : asTrimmedString(body.priority);
      const title = asTrimmedString(body.title);
      const description = asTrimmedString(body.description);

      if (
        (!Number.isFinite(computerId) && !pcNumber) ||
        (!Number.isFinite(labId) && !labCode) ||
        !reporterName ||
        !reporterStudentId ||
        !category ||
        !title ||
        !description
      ) {
        res.status(400).json({ error: 'All complaint fields are required.' });
        return;
      }
      if (!PROBLEM_CATEGORIES.includes(category)) {
        res.status(400).json({ error: 'Select a valid problem category.' });
        return;
      }
      if (!COMPLAINT_PRIORITIES.includes(priority)) {
        res.status(400).json({ error: 'Select a valid priority level.' });
        return;
      }
      if (title.length < 5 || description.length < 12) {
        res.status(400).json({
          error: 'Provide at least 5 characters for the title and 12 characters for the description.',
        });
        return;
      }

      const complaint = await createComplaint({
        computerId: Number.isFinite(computerId) ? computerId : undefined,
        labId: Number.isFinite(labId) ? labId : undefined,
        labCode: labCode || undefined,
        pcNumber: pcNumber || undefined,
        reporterUid: req.user.uid,
        reporterName,
        reporterStudentId,
        category,
        priority,
        title,
        description,
      });
      res.status(201).json({ complaint });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to submit complaint';
      res.status(getErrorStatus(error, 500)).json({ error: message });
    }
  });

  app.patch('/api/complaints/:id', requireAuth, async (req, res) => {
    try {
      const complaintId = Number(req.params.id);
      if (!Number.isInteger(complaintId) || complaintId <= 0) {
        res.status(400).json({ error: 'Invalid complaint ID.' });
        return;
      }

      const role = req.user.role;
      const body = getBodyObject(req);
      const { priority, status, assignedTechnician, resolutionSummary, comment, actorName } = body;

      if (role === 'student') {
        if (
          priority !== undefined ||
          status !== undefined ||
          assignedTechnician !== undefined ||
          resolutionSummary !== undefined
        ) {
          res.status(403).json({
            error: 'Forbidden: Students can only add follow-up comments to complaints.',
          });
          return;
        }
        if (typeof comment !== 'string' || !comment.trim()) {
          res.status(400).json({ error: 'Comment text is required.' });
          return;
        }
      }

      if (role === 'technician' && priority !== undefined) {
        res.status(403).json({
          error: 'Forbidden: Only Department Admins can change complaint priority.',
        });
        return;
      }

      if (priority !== undefined && (typeof priority !== 'string' || !COMPLAINT_PRIORITIES.includes(priority))) {
        res.status(400).json({ error: 'Invalid priority value.' });
        return;
      }

      if (status !== undefined && (typeof status !== 'string' || !COMPLAINT_STATUSES.includes(status))) {
        res.status(400).json({ error: 'Invalid complaint status.' });
        return;
      }

      if (
        assignedTechnician !== undefined &&
        assignedTechnician !== null &&
        typeof assignedTechnician !== 'string'
      ) {
        res.status(400).json({ error: 'Invalid technician value.' });
        return;
      }

      if (
        resolutionSummary !== undefined &&
        resolutionSummary !== null &&
        typeof resolutionSummary !== 'string'
      ) {
        res.status(400).json({ error: 'Invalid resolution summary.' });
        return;
      }

      if (comment !== undefined && typeof comment !== 'string') {
        res.status(400).json({ error: 'Invalid comment format.' });
        return;
      }

      const safeActorName =
        asTrimmedString(actorName) ||
        req.user.name ||
        (role === 'admin' ? 'Department Admin' : role === 'technician' ? 'Lab Technician' : req.user.email);

      await updateComplaint(complaintId, {
        priority: role === 'admin' ? priority : undefined,
        status: role === 'student' ? undefined : status,
        assignedTechnician:
          role === 'student'
            ? undefined
            : assignedTechnician === null
              ? null
              : typeof assignedTechnician === 'string'
                ? assignedTechnician.trim() || null
                : undefined,
        resolutionSummary:
          role === 'student'
            ? undefined
            : resolutionSummary === null
              ? null
              : typeof resolutionSummary === 'string'
                ? resolutionSummary
                : undefined,
        comment: typeof comment === 'string' ? comment : undefined,
        actorName: safeActorName,
        actorRole: role,
      });

      const workspace = await getWorkspaceState(role);
      res.json(workspace);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to update complaint';
      res.status(getErrorStatus(error, 500)).json({ error: message });
    }
  });

  app.post('/api/notifications/read', requireAuth, async (req, res) => {
    try {
      const body = getBodyObject(req);
      const rawId = body.notificationId;
      let notificationId;
      if (rawId !== undefined && rawId !== null && rawId !== '') {
        notificationId = Number(rawId);
        if (!Number.isFinite(notificationId) || notificationId <= 0) {
          res.status(400).json({ error: 'Invalid notification ID.' });
          return;
        }
      }
      await markNotificationsRead(notificationId, req.user.role);
      res.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to update notifications';
      res.status(getErrorStatus(error, 500)).json({ error: message });
    }
  });

  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const publicPath = path.resolve(__dirname, 'public');
  const sharedLibPath = path.resolve(__dirname, 'src/lib');

  app.use('/shared', express.static(sharedLibPath));
  app.use(express.static(publicPath));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(publicPath, 'index.html'));
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LabFix server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((error) => {
  console.error('Failed to start LabFix server:', error);
  process.exit(1);
});
