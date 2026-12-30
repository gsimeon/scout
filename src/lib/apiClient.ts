import { auth } from './firebase';

/**
 * Wrapper around fetch() that automatically attaches the current signed-in user's
 * Firebase ID token as `Authorization: Bearer <token>` on protected Scout API calls.
 */
export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const user = auth.currentUser;
  if (user && !headers.has('Authorization')) {
    try {
      const idToken = await user.getIdToken();
      if (idToken) {
        headers.set('Authorization', `Bearer ${idToken}`);
      }
    } catch (err) {
      console.warn('Unable to retrieve Firebase ID token:', err instanceof Error ? err.message : err);
    }
  }
  return fetch(input, { ...init, headers });
}
