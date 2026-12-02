"use client";

import { AccountPrivacySection } from "@/components/account/AccountPrivacySection";
import { ProfileCard } from "@/components/account/ProfileCard";
import { useAuth } from "@/lib/auth/AuthProvider";

export default function AccountProfilePage() {
  const { user } = useAuth();
  return (
    <>
      <ProfileCard />
      {user && <AccountPrivacySection />}
    </>
  );
}
