import { ALLOWED_SIGNIN_DOMAIN, isAllowedDiuEmail, isValidRole } from '/shared/labfix-logic.js';

let activeSession = null;

export function getActiveSession() {
  if (!activeSession?.token || !activeSession?.user?.email) return null;
  return activeSession;
}

export async function signInWithDiuAccount({ email, password, role, fullName }) {
  const normalized = (email || '').trim().toLowerCase();
  if (!isAllowedDiuEmail(normalized)) {
    throw new Error(
      `Only @${ALLOWED_SIGNIN_DOMAIN} university email addresses are allowed to sign in.`,
    );
  }
  if (!isValidRole(role)) {
    throw new Error('Select a valid portal role: Student, Admin, or Technician.');
  }

  const res = await fetch('/api/auth/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: normalized, password, role, fullName }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Unable to sign in. Please check your credentials.');
  }

  const session = await res.json();
  activeSession = session;
  return session;
}

export function logOut() {
  activeSession = null;
}

export async function authFetch(input, init = {}) {
  const session = getActiveSession();
  if (!session?.token) {
    throw new Error('User must be signed in.');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${session.token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}
