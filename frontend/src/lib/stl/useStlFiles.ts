import { useQuery } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api/ApiError";
import { useAuth } from "@/lib/auth/AuthProvider";
import { stlFilesApi, stlFilesKeys, type OwnedStlFile } from "./stlFilesApi";

// A 401 is final; a transport/5xx failure is retried once.
function retryOnce(failureCount: number, error: unknown): boolean {
  const e = error as ApiError | undefined;
  return !(e?.kind === "http" && e.status !== undefined && e.status < 500) && failureCount < 1;
}

export function useOwnedStlFiles() {
  const { user } = useAuth();
  return useQuery<OwnedStlFile[], ApiError>({
    queryKey: stlFilesKeys.owned(),
    queryFn: () => stlFilesApi.listOwned(),
    enabled: Boolean(user),
    retry: retryOnce,
  });
}
