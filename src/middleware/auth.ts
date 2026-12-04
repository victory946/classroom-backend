import type { NextFunction, Request, Response } from "express";
import { fromNodeHeaders } from "better-auth/node";

import { auth } from "../lib/auth.js";

export type AppRole = "admin" | "teacher" | "student";

const isAppRole = (role: unknown): role is AppRole =>
  role === "admin" || role === "teacher" || role === "student";

export const requireAuth = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
      query: { disableCookieCache: true },
    });

    if (!session) {
      return res.status(401).json({ error: "Authentication required" });
    }

    if (!isAppRole(session.user.role)) {
      return res.status(403).json({ error: "Invalid account role" });
    }

    req.user = {
      id: session.user.id,
      role: session.user.role,
    };

    next();
  } catch (error) {
    console.error("Authentication middleware error:", error);
    res.status(500).json({ error: "Failed to verify session" });
  }
};

export const requireRole =
  (...roles: AppRole[]) =>
  (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: "Authentication required" });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Insufficient permissions" });
    }

    next();
  };
