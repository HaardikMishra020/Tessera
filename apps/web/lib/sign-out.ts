/**
 * Ends the session behind the console's and the portal's Sign out buttons. The API ends whatever
 * session the cookie names and clears the cookie in every state, so a refusal here is unexpected:
 * the caller shows the message and stays on the page, because the person is still signed in.
 */
export type SignOutResult = { ok: true } | { ok: false; message: string };

export const SIGN_OUT_FAILED = "Couldn't sign out. Try again.";

export async function requestSignOut(fetchImpl: typeof fetch = fetch): Promise<SignOutResult> {
  try {
    const res = await fetchImpl('/api/v1/auth/sign-out', { method: 'POST' });
    return res.ok ? { ok: true } : { ok: false, message: SIGN_OUT_FAILED };
  } catch {
    return { ok: false, message: SIGN_OUT_FAILED };
  }
}
