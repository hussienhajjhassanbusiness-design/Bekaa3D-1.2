import { useQuery, type QueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/apiClient";
import { publicSettingsKeys } from "./publicSettingsKeys";
import { toPublicSettingsModel, type PublicSettingsModel, type PublicSettingsRead } from "./publicSettingsModel";

// The one shared GET /api/v1/settings/public query — FloatingWhatsAppButton
// (global shell) and the product-detail WhatsApp CTA both call this same
// hook, so they share one cached fetch rather than each issuing their own
// request (#ARCHITECTURE-CANONICAL-PUBLIC-SETTINGS). Public settings change
// rarely (an admin action), so a session fetches them once; the backend's
// Cache-Control (max-age=60) also lets the browser reuse them across full
// page loads. Anything that must see a just-changed value calls
// refreshPublicSettings(), which skips both caches.
const PUBLIC_SETTINGS_PATH = "/api/v1/settings/public";

async function fetchPublicSettings(cache?: RequestCache): Promise<PublicSettingsModel> {
  const raw = await apiClient.get<PublicSettingsRead>(PUBLIC_SETTINGS_PATH, cache ? { cache } : {});
  return toPublicSettingsModel(raw);
}

export function usePublicSettings() {
  return useQuery({
    queryKey: publicSettingsKeys.current(),
    queryFn: () => fetchPublicSettings(),
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

export function refreshPublicSettings(queryClient: QueryClient): Promise<PublicSettingsModel> {
  return queryClient.fetchQuery({
    queryKey: publicSettingsKeys.current(),
    queryFn: () => fetchPublicSettings("reload"),
    staleTime: 0,
  });
}
