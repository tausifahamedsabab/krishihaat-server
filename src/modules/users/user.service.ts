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
  const updates = pickAllowedProfileUpdates(body);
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
  assertValidUserId(targetUserId);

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

export async function setOperatorVerification(targetUserId: string, verified: boolean) {
  assertValidUserId(targetUserId);

  const update = verified
    ? { $set: { role: "operator" as const, isVerified: true } }
    : { $set: { isVerified: false } };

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
