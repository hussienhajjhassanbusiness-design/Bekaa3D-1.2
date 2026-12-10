import { isSafeReturnTo } from "./returnTo";

// Where a customer was headed when they signed up. The emailed verification
// link can't carry it, so it waits here (this browser only) until verified.
const STORAGE_KEY = "bekaa3d.pendingReturnTo";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function savePendingReturnTo(path: string | null | undefined): void {
  const store = storage();
  if (!store) return;
  try {
    if (isSafeReturnTo(path) && path !== "/") store.setItem(STORAGE_KEY, path);
    else store.removeItem(STORAGE_KEY);
  } catch {
    // Storage full or blocked: the customer simply lands on the default page.
  }
}

// Reads and forgets the saved path; only a safe same-origin path comes back.
export function takePendingReturnTo(): string | null {
  const store = storage();
  if (!store) return null;
  try {
    const value = store.getItem(STORAGE_KEY);
    store.removeItem(STORAGE_KEY);
    return isSafeReturnTo(value) ? value : null;
  } catch {
    return null;
  }
}
