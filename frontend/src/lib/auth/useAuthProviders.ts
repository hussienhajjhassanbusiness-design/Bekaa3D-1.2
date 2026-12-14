"use client";

// VS-051 (ADR-060) — which optional sign-in methods this deployment offers. Read at runtime from
// GET /api/v1/auth/providers, so switching Google on or off needs no frontend rebuild.
//
// Fails closed: while loading, on any error, and when the answer is anything but `google: true`,
// nothing is offered — a disabled or broken backend never shows a dead button. Deliberately not a
// react-query hook: the answer is one boolean per page view and the login and register pages
// render without a query client in their tests.
import { useEffect, useState } from "react";
import { apiClient } from "@/lib/api/apiClient";

export interface AuthProviders {
  google: boolean;
}

interface ProvidersBody {
  google?: unknown;
}

export function useAuthProviders(): AuthProviders {
  const [providers, setProviders] = useState<AuthProviders>({ google: false });

  useEffect(() => {
    let cancelled = false;
    apiClient
      .get<ProvidersBody>("/api/v1/auth/providers")
      .then((body) => {
        if (!cancelled && body?.google === true) {
          setProviders({ google: true });
        }
      })
      .catch(() => {
        // Anything wrong here simply means no Google button.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return providers;
}
