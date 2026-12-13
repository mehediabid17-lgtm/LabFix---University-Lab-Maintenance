export const ALLOWED_SIGNIN_DOMAIN = 'diu.edu.bd';

export const ALLOWED_ROLES = ['student', 'admin', 'technician'];

export const ROLE_LABELS = {
  student: 'Student',
  admin: 'Admin',
  technician: 'Technician',
};

export const ALLOWED_BUILDINGS = ['AB1', 'AB2', 'AB3', 'AB4'];

export function getPcNumbersList() {
  return Array.from({ length: 25 }, (_, i) => String(i + 1).padStart(2, '0'));
}

export function isValidRole(role) {
  return typeof role === 'string' && ALLOWED_ROLES.includes(role);
}

export function isAllowedDiuEmail(email) {
  if (typeof email !== 'string') return false;
  const normalized = email.trim().toLowerCase();
  const parts = normalized.split('@');
  if (parts.length !== 2) return false;
  const [localPart, domain] = parts;
  if (!localPart || /\s/.test(localPart)) return false;
  return domain === ALLOWED_SIGNIN_DOMAIN;
}

export function deriveIdFromEmail(email) {
  if (typeof email !== 'string') return '';
  const local = email.trim().split('@')[0] || '';
  const match = local.match(/\d{2,3}-\d{2}-\d+/);
  return match ? match[0] : '';
}

export function deriveNameFromEmail(email) {
  if (typeof email !== 'string' || !email.trim()) return 'DIU Member';
  const rawLocal = email.trim().split('@')[0] || 'DIU Member';
  const embeddedId = deriveIdFromEmail(email);

  if (embeddedId && rawLocal.toLowerCase() === embeddedId.toLowerCase()) {
    return `DIU Student (${embeddedId})`;
  }

  let cleaned = embeddedId ? rawLocal.replace(embeddedId, ' ') : rawLocal;
  cleaned = cleaned.replace(/([a-z])([A-Z])/g, '$1 $2');

  const words = cleaned
    .split(/[._\-\s]+/)
    .map((part) => part.replace(/\d+$/g, '').trim())
    .filter((part) => /[a-zA-Z]/.test(part))
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase());

  if (words.length > 0) {
    return words.join(' ');
  }
  if (embeddedId) {
    return `DIU Student (${embeddedId})`;
  }
  return 'DIU Member';
}

export function validateLoginForm(input) {
  const errors = {};
  const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
  const password = typeof input?.password === 'string' ? input.password : '';
  const role = input?.role;

  if (!email) {
    errors.email = 'Enter your DIU university email address (e.g., 251-35-118@diu.edu.bd).';
  } else if (!email.includes('@')) {
    errors.email = 'Enter a valid email address ending with @diu.edu.bd.';
  } else if (!isAllowedDiuEmail(email)) {
    errors.email = `Only @${ALLOWED_SIGNIN_DOMAIN} university email addresses are permitted.`;
  }

  if (!password) {
    errors.password = 'Enter your DIU email password.';
  } else if (password.length < 6) {
    errors.password = 'Password must be at least 6 characters long.';
  }

  if (!isValidRole(role)) {
    errors.role = 'Select a valid portal role: Student, Admin, or Technician.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalizedEmail: email,
  };
}

export const PROBLEM_CATEGORIES = [
  'Hardware Malfunction',
  'Software / IDE Error',
  'Slow Performance',
  'OS / Boot Failure',
  'Keyboard / Mouse / Peripheral',
  'Network / Connectivity',
  'Display / Monitor',
  'Other',
];

export const COMPLAINT_PRIORITIES = [
  'low',
  'medium',
  'high',
  'critical',
];

export const COMPLAINT_STATUSES = [
  'pending',
  'in_progress',
  'resolved',
];

export const TECHNICIAN_ROSTER = [
  { name: 'Mehedi Hasan Abid', specialty: 'Hardware & OS Maintenance', id: 'TECH-426' },
  { name: 'Supranto Kermaker', specialty: 'Networking & Software Systems', id: 'TECH-289' },
];

export function normalizeLabCode(code) {
  if (typeof code !== 'string') return '';
  return code.trim().replace(/\s+/g, ' ').toUpperCase();
}

export function validateComplaintSubmission(input) {
  const errors = {};
  const str = (v) => (typeof v === 'string' ? v : '');
  const labCode = normalizeLabCode(str(input?.labCode));
  const pcNumber = str(input?.pcNumber).trim();
  const category = str(input?.category).trim();
  const reporterName = str(input?.reporterName).trim();
  const reporterStudentId = str(input?.reporterStudentId).trim();
  const title = str(input?.title).trim();
  const description = str(input?.description).trim();

  if (!labCode && !input?.labId) {
    errors.labId = 'Enter laboratory code / room (e.g., AB4 611).';
  }
  if (!pcNumber && !input?.computerId) {
    errors.computerId = 'Select a workstation PC number.';
  }
  if (!category || !PROBLEM_CATEGORIES.includes(category)) {
    errors.category = 'Choose a valid problem category.';
  }
  if (!reporterName) {
    errors.reporterName = 'Enter your full name.';
  }
  if (!reporterStudentId) {
    errors.reporterStudentId = 'Enter your student ID (e.g., 251-35-118).';
  }
  if (title.length < 5) {
    errors.title = 'Enter a concise issue summary (at least 5 characters).';
  }
  if (description.length < 12) {
    errors.description = 'Describe the symptoms in at least 12 characters so technicians can diagnose it.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export function validateLabForm(input, existingLabs) {
  const errors = {};
  const formattedCode = normalizeLabCode(input?.code);
  const labs = Array.isArray(existingLabs) ? existingLabs : [];
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  const capacity = Number(input?.capacity);
  const leadTech = typeof input?.leadTechnicianName === 'string' ? input.leadTechnicianName.trim() : '';

  if (!formattedCode) {
    errors.code = 'Enter laboratory code / room (e.g., AB4 611).';
  } else if (labs.some((lab) => normalizeLabCode(lab.code) === formattedCode)) {
    errors.code = `Laboratory code ${formattedCode} already exists.`;
  }

  if (name.length < 3) {
    errors.name = 'Enter the laboratory name (at least 3 characters).';
  }
  if (!Number.isFinite(capacity) || capacity < 1 || capacity > 200) {
    errors.capacity = 'Capacity must be between 1 and 200 workstations.';
  }
  if (!leadTech) {
    errors.leadTechnicianName = 'Assign a lead technician.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    formattedCode,
  };
}

export function validateComputerForm(input, existingComputers) {
  const errors = {};
  const computers = Array.isArray(existingComputers) ? existingComputers : [];
  const rawPc = typeof input?.pcNumber === 'string' ? input.pcNumber.trim().replace(/^PC/i, '') : '';
  const pcNumber = rawPc ? rawPc.padStart(2, '0') : '';
  const labCode = normalizeLabCode(input?.labCode);
  const pcCode = labCode ? `${labCode} - PC${pcNumber}` : `PC${pcNumber}`;
  const qrToken = `LABFIX:${pcCode.replace(/\s+/g, '')}`;

  if (!labCode && !input?.labId) {
    errors.labCode = 'Enter laboratory code / room (e.g., AB4 611).';
  }
  if (!pcNumber || !/^\d{2}$/.test(pcNumber)) {
    errors.pcNumber = 'Select a PC number from 01 to 25.';
  } else if (
    labCode &&
    computers.some(
      (pc) =>
        pc.pcCode.toUpperCase() === pcCode.toUpperCase() ||
        pc.qrToken.toUpperCase() === qrToken.toUpperCase(),
    )
  ) {
    errors.pcCode = `Workstation ${pcCode} is already registered.`;
  }

  if (typeof input?.seatLabel !== 'string' || !input.seatLabel.trim()) {
    errors.seatLabel = 'Enter seat or row location.';
  }
  if (typeof input?.cpu !== 'string' || !input.cpu.trim()) {
    errors.cpu = 'Specify CPU model.';
  }
  if (typeof input?.ram !== 'string' || !input.ram.trim()) {
    errors.ram = 'Specify RAM capacity.';
  }
  if (typeof input?.storage !== 'string' || !input.storage.trim()) {
    errors.storage = 'Specify storage configuration.';
  }
  if (typeof input?.os !== 'string' || !input.os.trim()) {
    errors.os = 'Specify operating system.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    labCode,
    pcCode,
    qrToken,
  };
}

export function resolveComputerByQrInput(computers, rawInput) {
  if (!Array.isArray(computers) || typeof rawInput !== 'string') return null;
  const normalized = rawInput.trim().toUpperCase();
  if (!normalized) return null;

  const cleanCode = normalized.startsWith('LABFIX:')
    ? normalized.slice('LABFIX:'.length).trim()
    : normalized;
  const compactClean = cleanCode.replace(/\s+/g, '');

  return (
    computers.find(
      (pc) =>
        pc.qrToken.toUpperCase() === normalized ||
        pc.pcCode.toUpperCase().replace(/\s+/g, '') === compactClean ||
        pc.pcCode.toUpperCase() === cleanCode,
    ) ?? null
  );
}

export function computeComputerStatusAfterComplaintChange(complaintsForComputer) {
  if (!Array.isArray(complaintsForComputer)) return 'operational';
  if (complaintsForComputer.some((c) => c.status === 'in_progress')) {
    return 'under_maintenance';
  }
  if (complaintsForComputer.some((c) => c.status === 'pending')) {
    return 'issue_reported';
  }
  return 'operational';
}

export function filterComplaints(complaints, filters, computersById, labsById) {
  if (!Array.isArray(complaints)) return [];
  const f = filters || {};
  const query = typeof f.search === 'string' ? f.search.trim().toLowerCase() : '';
  const labQuery = typeof f.labQuery === 'string' ? f.labQuery.trim().toLowerCase() : '';
  const statusFilter = f.status ?? 'all';
  const priorityFilter = f.priority ?? 'all';
  const categoryFilter = f.category ?? 'all';
  const techFilter = f.assignedTechnician ?? 'all';

  return complaints.filter((complaint) => {
    const pc = computersById?.get(complaint.computerId);
    const lab = labsById?.get(complaint.labId);

    if (f.labId && f.labId !== 'all' && complaint.labId !== f.labId) return false;
    if (labQuery) {
      const labMatch = [lab?.code ?? '', lab?.name ?? '', pc?.pcCode ?? '']
        .join(' ')
        .toLowerCase();
      if (!labMatch.includes(labQuery)) return false;
    }
    if (statusFilter !== 'all' && complaint.status !== statusFilter) return false;
    if (priorityFilter !== 'all' && complaint.priority !== priorityFilter) return false;
    if (categoryFilter !== 'all' && complaint.category !== categoryFilter) return false;
    if (
      techFilter !== 'all' &&
      (complaint.assignedTechnician ?? 'unassigned') !== techFilter
    ) {
      return false;
    }

    if (!query) return true;

    const haystack = [
      complaint.ticketNumber,
      complaint.title,
      complaint.description,
      complaint.reporterName,
      complaint.reporterStudentId,
      complaint.category,
      complaint.assignedTechnician ?? '',
      pc?.pcCode ?? '',
      lab?.code ?? '',
      lab?.name ?? '',
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(query);
  });
}

export function computeLabAnalytics(labs, computers, complaints) {
  const totalComplaints = complaints.length;
  const pendingCount = complaints.filter((c) => c.status === 'pending').length;
  const inProgressCount = complaints.filter((c) => c.status === 'in_progress').length;
  const resolvedList = complaints.filter((c) => c.status === 'resolved');
  const resolvedCount = resolvedList.length;

  const resolutionRate =
    totalComplaints === 0 ? 100 : Math.round((resolvedCount / totalComplaints) * 100);

  let totalHours = 0;
  let validResolutionCount = 0;
  for (const item of resolvedList) {
    if (!item.resolvedAt) continue;
    const start = new Date(item.createdAt).getTime();
    const end = new Date(item.resolvedAt).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      totalHours += (end - start) / (1000 * 60 * 60);
      validResolutionCount += 1;
    }
  }
  const avgResolutionHours =
    validResolutionCount === 0
      ? 0
      : Math.round((totalHours / validResolutionCount) * 10) / 10;

  const operationalPcs = computers.filter((pc) => pc.status === 'operational').length;
  const totalPcs = computers.length;

  const byLab = labs.map((lab) => {
    const labComplaints = complaints.filter((c) => c.labId === lab.id);
    const resolved = labComplaints.filter((c) => c.status === 'resolved').length;
    return {
      labId: lab.id,
      labCode: lab.code,
      labName: lab.name,
      total: labComplaints.length,
      open: labComplaints.length - resolved,
      resolved,
    };
  });

  const byCategory = PROBLEM_CATEGORIES.map((category) => ({
    category,
    count: complaints.filter((c) => c.category === category).length,
  })).filter((entry) => entry.count > 0);

  const labsById = new Map(labs.map((lab) => [lab.id, lab]));
  const recurringPcs = computers
    .map((pc) => {
      const pcIssues = complaints.filter((c) => c.computerId === pc.id);
      const openIssues = pcIssues.filter((c) => c.status !== 'resolved').length;
      return {
        computerId: pc.id,
        pcCode: pc.pcCode,
        labCode: labsById.get(pc.labId)?.code ?? 'LAB',
        totalIssues: pcIssues.length,
        openIssues,
      };
    })
    .filter((row) => row.totalIssues > 0)
    .sort((a, b) => b.openIssues - a.openIssues || b.totalIssues - a.totalIssues)
    .slice(0, 5);

  return {
    totalComplaints,
    pendingCount,
    inProgressCount,
    resolvedCount,
    resolutionRate,
    avgResolutionHours,
    operationalPcs,
    totalPcs,
    byLab,
    byCategory,
    recurringPcs,
  };
}

/**
 * Generates a deterministic 21x21 QR-style matrix with standard 7x7 finder patterns
 * in three corners and deterministic payload modules derived from the asset token.
 */
export function generateQrMatrix(value) {
  const size = 21;
  const grid = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false),
  );

  const drawFinder = (startRow, startCol) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const isCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        grid[startRow + r][startCol + c] = isBorder || isCenter;
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    grid[6][i] = i % 2 === 0;
    grid[i][6] = i % 2 === 0;
  }

  const isReserved = (r, c) => {
    const topLeft = r < 8 && c < 8;
    const topRight = r < 8 && c >= size - 8;
    const bottomLeft = r >= size - 8 && c < 8;
    const timing = r === 6 || c === 6;
    return topLeft || topRight || bottomLeft || timing;
  };

  const text = typeof value === 'string' ? value : String(value ?? '');
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (isReserved(r, c)) continue;
      hash ^= (r + 1) * 31 + (c + 1) * 17;
      hash = Math.imul(hash, 16777619);
      grid[r][c] = (hash & 1) === 1;
    }
  }

  return grid;
}

export function formatRelativeTime(isoDate) {
  const timestamp = new Date(isoDate).getTime();
  if (!Number.isFinite(timestamp)) return 'Recently';
  const diffMinutes = Math.max(0, Math.round((Date.now() - timestamp) / 60000));
  if (diffMinutes < 1) return 'Just now';
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.round(diffHours / 24);
  return `${diffDays}d ago`;
}
