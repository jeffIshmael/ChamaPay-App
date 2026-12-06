import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";

interface AdminJWTPayload {
  role: "admin";
  admin: true;
  iat?: number;
  exp?: number;
}

export function getAdminJwtSecret(): string {
  const secret = process.env.ADMIN_JWT_SECRET?.trim() || process.env.JWT_SECRET?.trim();
  if (!secret) {
    throw new Error("JWT_SECRET or ADMIN_JWT_SECRET must be configured");
  }
  return secret;
}

export const requireAdminToken = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authorization required" });
      return;
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      res.status(401).json({ error: "Token not provided" });
      return;
    }

    const decoded = jwt.verify(token, getAdminJwtSecret()) as AdminJWTPayload;
    if (!decoded || decoded.role !== "admin" || decoded.admin !== true) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    next();
  } catch (error) {
    res.status(401).json({ error: "Invalid or expired admin token" });
  }
};

