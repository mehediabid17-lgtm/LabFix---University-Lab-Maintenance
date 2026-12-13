import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { requireAuth, requireRole, signSessionToken } from './src/middleware/auth.js';
import {
  ALLOWED_SIGNIN_DOMAIN,
  isAllowedDiuEmail,
  isValidRole,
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

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json());

  // Authenticated profile sync & workspace routes (MySQL)
  app.post('/api/auth/session', async (req, res) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const role = req.body?.role;
      const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName : undefined;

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
      const status =
        error && typeof error === 'object' && error.statusCode === 401 ? 401 : 500;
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
      const uid = req.user.uid;
      const email = req.user.email ?? '';
      const { fullName, studentOrStaffId, department } = req.body;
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
      res.status(500).json({ error: message });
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
      const { code, name, building, capacity, leadTechnicianName } = req.body;
      if (!code?.trim() || !name?.trim() || !building?.trim() || !leadTechnicianName?.trim()) {
        res.status(400).json({ error: 'All laboratory fields are required.' });
        return;
      }
      const lab = await createLaboratory({
        code,
        name,
        building,
        capacity: Number(capacity) || 30,
        leadTechnicianName,
      });
      res.status(201).json({ lab });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create laboratory';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/computers', requireAuth, requireRole('admin'), async (req, res) => {
    try {
      const { pcCode, pcNumber, labId, labCode, seatLabel, cpu, ram, storage, os } = req.body;
      if (
        (!pcCode?.trim() && !pcNumber?.trim()) ||
        (!labId && !labCode?.trim()) ||
        !seatLabel?.trim() ||
        !cpu?.trim() ||
        !ram?.trim() ||
        !storage?.trim() ||
        !os?.trim()
      ) {
        res.status(400).json({ error: 'All computer specification fields are required.' });
        return;
      }
      const computer = await createComputer({
        pcCode,
        pcNumber,
        labId: labId ? Number(labId) : undefined,
        labCode,
        seatLabel,
        cpu,
        ram,
        storage,
        os,
      });
      res.status(201).json({ computer });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to register computer';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/complaints', requireAuth, requireRole('student'), async (req, res) => {
    try {
      const {
        computerId,
        labId,
        labCode,
        pcNumber,
        reporterName,
        reporterStudentId,
        category,
        priority,
        title,
        description,
      } = req.body;

      if (
        (!computerId && !pcNumber?.trim()) ||
        (!labId && !labCode?.trim()) ||
        !reporterName?.trim() ||
        !reporterStudentId?.trim() ||
        !category ||
        !title?.trim() ||
        !description?.trim()
      ) {
        res.status(400).json({ error: 'All complaint fields are required.' });
        return;
      }

      const complaint = await createComplaint({
        computerId: computerId ? Number(computerId) : undefined,
        labId: labId ? Number(labId) : undefined,
        labCode,
        pcNumber,
        reporterUid: req.user.uid,
        reporterName,
        reporterStudentId,
        category,
        priority: priority ?? 'medium',
        title,
        description,
      });
      res.status(201).json({ complaint });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to submit complaint';
      res.status(500).json({ error: message });
    }
  });

  app.patch('/api/complaints/:id', requireAuth, async (req, res) => {
    try {
      const complaintId = Number(req.params.id);
      if (!Number.isFinite(complaintId)) {
        res.status(400).json({ error: 'Invalid complaint ID.' });
        return;
      }

      const role = req.user.role;
      const {
        priority,
        status,
        assignedTechnician,
        resolutionSummary,
        comment,
        actorName,
      } = req.body;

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
        if (!comment?.trim()) {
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

      const safeActorName =
        actorName?.trim() ||
        req.user.name ||
        (role === 'admin' ? 'Department Admin' : role === 'technician' ? 'Lab Technician' : req.user.email);

      await updateComplaint(complaintId, {
        priority: role === 'admin' ? priority : undefined,
        status: role === 'student' ? undefined : status,
        assignedTechnician: role === 'student' ? undefined : assignedTechnician,
        resolutionSummary: role === 'student' ? undefined : resolutionSummary,
        comment,
        actorName: safeActorName,
        actorRole: role,
      });

      const workspace = await getWorkspaceState(role);
      res.json(workspace);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to update complaint';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/notifications/read', requireAuth, async (req, res) => {
    try {
      const { notificationId } = req.body;
      await markNotificationsRead(
        notificationId !== undefined ? Number(notificationId) : undefined,
        req.user.role,
      );
      res.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to update notifications';
      res.status(500).json({ error: message });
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
