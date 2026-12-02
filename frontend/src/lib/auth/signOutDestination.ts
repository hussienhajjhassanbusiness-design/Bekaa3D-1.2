// A one-shot "where to go once signed out" for a flow that ends the session
// on a guarded page (account deletion): ProtectedRoute uses it instead of
// its usual /login redirect, so the guard and the flow don't race.
let pending: string | null = null;

export function leaveAfterSignOut(path: string): void {
  pending = path;
}

export function takeSignOutDestination(): string | null {
  const path = pending;
  pending = null;
  return path;
}
