import type { NextFunction, Request, Response } from "express";

function forbidden(res: Response, message: string): void {
  res.status(403).json({ success: false, message });
}

export function verifyUser(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ success: false, message: "Unauthorized" });
    return;
  }
  next();
}

/**
 * Only buyers (role "user") may place orders. Operators and admins manage
 * their own dashboards instead.
 */
export function verifyBuyer(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ success: false, message: "Unauthorized" });
    return;
  }

  if (req.user.role !== "user") {
    forbidden(res, "Only buyers can place orders.");
    return;
  }

  next();
}

export function verifyOperator(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ success: false, message: "Unauthorized" });
    return;
  }

  if (req.user.role !== "operator" || !req.user.isVerified) {
    forbidden(res, "Verified operator access required");
    return;
  }

  next();
}

export function verifyOperatorOrAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ success: false, message: "Unauthorized" });
    return;
  }

  const isAdmin = req.user.role === "admin";
  const isVerifiedOperator = req.user.role === "operator" && req.user.isVerified;

  if (!isAdmin && !isVerifiedOperator) {
    forbidden(res, "Verified operator or admin access required");
    return;
  }

  next();
}

export function verifyAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ success: false, message: "Unauthorized" });
    return;
  }

  if (req.user.role !== "admin") {
    forbidden(res, "Admin access required");
    return;
  }

  next();
}
