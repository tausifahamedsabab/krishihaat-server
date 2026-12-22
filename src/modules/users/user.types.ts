export const USER_ROLES = ["user", "operator", "admin"] as const;

export type UserRole = (typeof USER_ROLES)[number];

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  image: string | null;
  phone: string | null;
  district: string | null;
  address: string | null;
  farmName: string | null;
  role: UserRole;
  isVerified: boolean;
  /**
   * Admin-set reason from the most recent operator rejection.
   * Exposed only to the account owner via the self-profile API
   * and to admins in the admin user list; never in
   * public batch/order payloads.
   */
  operatorRejectionReason?: string | null;
  /** ISO timestamp of the last notification mark-read; server-owned only. */
  notificationsLastReadAt?: string | null;
}

export const ALLOWED_PROFILE_FIELDS = [
  "name",
  "image",
  "phone",
  "district",
  "address",
  "farmName",
] as const;

export type AllowedProfileField = (typeof ALLOWED_PROFILE_FIELDS)[number];

export type ProfileUpdates = Partial<Record<AllowedProfileField, string>>;
