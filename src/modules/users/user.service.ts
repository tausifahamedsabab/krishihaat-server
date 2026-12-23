import mongoose from "mongoose";

import { HttpError } from "../../common/http-error.js";
import { UserModel, serializeAuthenticatedUser, type UserLeanDocument } from "./user.model.js";
import {
  ALLOWED_PROFILE_FIELDS,
  USER_ROLES,
  type ProfileUpdates,
  type UserRole,
} from "./user.types.js";

const MAX_FIELD_LENGTH = 300;

export function pickAllowedProfileUpdates(body: Record<string, unknown>): ProfileUpdates {
  const updates: ProfileUpdates = {};

  for (const field of ALLOWED_PROFILE_FIELDS) {
    const value = body[field];
    if (value === undefined) {
      continue;
    }
    if (value === null) {
      if (field !== "name") {
        updates[field] = "";
      }
      continue;
    }
    if (typeof value !== "string") {
      throw new HttpError(400, `Field "${field}" must be a string.`);
    }
    const trimmed = value.trim();
    if (field === "name" && trimmed === "") {
      throw new HttpError(400, "Name cannot be empty.");
    }
    if (trimmed.length > MAX_FIELD_LENGTH) {
      throw new HttpError(400, `Field "${field}" is too long.`);
    }
    if (field === "image" && trimmed !== "" && !/^https?:\/\//i.test(trimmed)) {
      throw new HttpError(400, "Image must be an http(s) URL.");
    }
    updates[field] = trimmed;
  }

  if (Object.keys(updates).length === 0) {
    throw new HttpError(400, "No allowed profile fields were provided.");
  }

  return updates;
}

function assertValidUserId(id: string): void {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new HttpError(404, "User not found.");
  }
}

export async function updateOwnProfile(userId: string, body: Record<string, unknown>) {
  const updates: Record<string, unknown> = pickAllowedProfileUpdates(body);

  // A non-empty farmName marks a pending operator application for a
  // non-verified user. Changing farmName (e.g. reapplying after a
  // rejection) starts a fresh application, so any previous rejection
  // reason is cleared. Unrelated profile saves keep the reason.
  if (updates.farmName !== undefined) {
    const current = (await UserModel.findById(userId)
      .select("farmName")
      .lean()) as { farmName?: string | null } | null;
    const nextFarmName = typeof updates.farmName === "string" ? updates.farmName : null;
    if (!current || (current.farmName ?? null) !== nextFarmName) {
      updates.operatorRejectionReason = null;
    }
  }

  const updated = (await UserModel.findByIdAndUpdate(userId, { $set: updates }, {
    returnDocument: "after",
  }).lean()) as UserLeanDocument | null;

  if (!updated) {
    throw new HttpError(404, "User not found.");
  }

  return serializeAuthenticatedUser(updated);
}

export function parseUserRole(value: unknown): UserRole {
  if (typeof value !== "string" || !(USER_ROLES as readonly string[]).includes(value)) {
    throw new HttpError(400, `Role must be one of: ${USER_ROLES.join(", ")}.`);
  }
  return value as UserRole;
}

export async function setUserRole(targetUserId: string, role: UserRole) {
  const validRole = parseUserRole(role);

  // Admin role can only be granted through the trusted local bootstrap
  // script — never through this API.
  if (validRole === "admin") {
    throw new HttpError(400, "Admin role can only be granted through the trusted bootstrap process.");
  }

  assertValidUserId(targetUserId);

  const target = (await UserModel.findById(targetUserId).select("role").lean()) as UserLeanDocument | null;
  if (!target) {
    throw new HttpError(404, "User not found.");
  }
  if (target.role === "admin") {
    throw new HttpError(403, "Admin accounts cannot be modified through this endpoint.");
  }

  const updated = (await UserModel.findByIdAndUpdate(
    targetUserId,
    { $set: { role: validRole } },
    { returnDocument: "after" },
  ).lean()) as UserLeanDocument | null;

  if (!updated) {
    throw new HttpError(404, "User not found.");
  }

  return serializeAuthenticatedUser(updated);
}

export async function setOperatorVerification(
  targetUserId: string,
  verified: boolean,
  rejectionReason?: string,
) {
  assertValidUserId(targetUserId);

  let normalizedReason: string | undefined;
  if (!verified && rejectionReason !== undefined) {
    normalizedReason = rejectionReason.trim();
    if (normalizedReason.length > 300) {
      throw new HttpError(400, "Rejection reason is too long.");
    }
  }

  const update = verified
    ? { $set: { role: "operator" as const, isVerified: true, operatorRejectionReason: null } }
    : { $set: { isVerified: false, operatorRejectionReason: normalizedReason ?? null } };

  const updated = (await UserModel.findByIdAndUpdate(targetUserId, update, {
    returnDocument: "after",
  }).lean()) as UserLeanDocument | null;

  if (!updated) {
    throw new HttpError(404, "User not found.");
  }

  return serializeAuthenticatedUser(updated);
}

export async function bootstrapFirstAdminByEmail(email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !normalizedEmail.includes("@")) {
    throw new HttpError(400, "A valid admin email is required.");
  }

  const updated = (await UserModel.findOneAndUpdate(
    { email: normalizedEmail },
    { $set: { role: "admin" as const } },
    { returnDocument: "after" },
  ).lean()) as UserLeanDocument | null;

  if (!updated) {
    throw new HttpError(404, "No user exists with that email. Register the account first, then rerun the bootstrap.");
  }

  return serializeAuthenticatedUser(updated);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function serializeAdminUser(user: UserLeanDocument) {
  return {
    ...serializeAuthenticatedUser(user),
    emailVerified: user.emailVerified,
    operatorRejectionReason: user.operatorRejectionReason ?? null,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export async function listAdminUsers(options: {
  page: number;
  limit: number;
  q?: string;
  role?: string;
  verification?: string;
}) {
  const filter: Record<string, unknown> = {};

  if (options.q) {
    const pattern = escapeRegExp(options.q);
    filter.$or = [
      { name: { $regex: pattern, $options: "i" } },
      { email: { $regex: pattern, $options: "i" } },
    ];
  }

  if (options.role) {
    if (!(USER_ROLES as readonly string[]).includes(options.role)) {
      throw new HttpError(400, `Role must be one of: ${USER_ROLES.join(", ")}.`);
    }
    filter.role = options.role;
  }

  if (options.verification === "verified") {
    filter.isVerified = true;
  } else if (options.verification === "unverified") {
    filter.isVerified = false;
  } else if (options.verification === "pending_operator") {
    // Awaiting verification: either a buyer application (farm name with the
    // buyer role) or an operator account created through registration.
    filter.isVerified = false;
    filter.$or = [
      { role: "operator" },
      { role: "user", farmName: { $exists: true, $nin: [null, ""] } },
    ];
  } else if (options.verification) {
    throw new HttpError(400, "Verification filter must be verified, unverified or pending_operator.");
  }

  const skip = (options.page - 1) * options.limit;
  const [total, users] = await Promise.all([
    UserModel.countDocuments(filter),
    UserModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(options.limit).lean(),
  ]);

  return {
    data: (users as unknown as UserLeanDocument[]).map(serializeAdminUser),
    pagination: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    },
  };
}

export async function getAdminUserById(id: string) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return null;
  }
  const user = (await UserModel.findById(id).lean()) as UserLeanDocument | null;
  return user ? serializeAdminUser(user) : null;
}
