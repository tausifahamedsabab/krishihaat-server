import mongoose, { Schema, type Types } from "mongoose";

import { USER_ROLES, type AuthenticatedUser } from "./user.types.js";

export interface UserDocumentFields {
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  phone?: string | null;
  district?: string | null;
  address?: string | null;
  farmName?: string | null;
  role: (typeof USER_ROLES)[number];
  isVerified: boolean;
  operatorRejectionReason?: string | null;
  notificationsLastReadAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UserLeanDocument extends UserDocumentFields {
  _id: Types.ObjectId;
}

const userSchema = new Schema<UserDocumentFields>(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    // Uniqueness is owned by the Better Auth adapter index on this same
    // collection; do not declare a second unique index here.
    email: { type: String, required: true, trim: true, lowercase: true },
    emailVerified: { type: Boolean, required: true, default: false },
    image: { type: String, default: null },
    phone: { type: String, trim: true, default: undefined },
    district: { type: String, trim: true, default: undefined },
    address: { type: String, trim: true, default: undefined },
    farmName: { type: String, trim: true, default: undefined },
    role: { type: String, enum: USER_ROLES, required: true, default: "user", index: true },
    isVerified: { type: Boolean, required: true, default: false },
    operatorRejectionReason: { type: String, trim: true, maxlength: 300, default: undefined },
    // Server-owned only: written exclusively by POST /api/notifications/read.
    // Never accepted from profile updates or Better Auth additional fields.
    notificationsLastReadAt: { type: Date, default: undefined },
  },
  {
    collection: "users",
    timestamps: true,
  },
);

export const UserModel = mongoose.models.User ?? mongoose.model<UserDocumentFields>("User", userSchema);

export function serializeAuthenticatedUser(user: UserLeanDocument): AuthenticatedUser {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    image: user.image ?? null,
    phone: user.phone ?? null,
    district: user.district ?? null,
    address: user.address ?? null,
    farmName: user.farmName ?? null,
    role: user.role,
    isVerified: user.isVerified,
    operatorRejectionReason: user.operatorRejectionReason ?? null,
    notificationsLastReadAt: user.notificationsLastReadAt
      ? new Date(user.notificationsLastReadAt).toISOString()
      : null,
  };
}

export async function findAuthUserById(id: string): Promise<AuthenticatedUser | null> {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return null;
  }

  const user = (await UserModel.findById(id)
    .select(
      "name email image phone district address farmName role isVerified " +
        "operatorRejectionReason notificationsLastReadAt",
    )
    .lean()) as UserLeanDocument | null;

  return user ? serializeAuthenticatedUser(user) : null;
}
