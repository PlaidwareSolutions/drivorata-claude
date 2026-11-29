// SEC-4: staff location scope.
//
// tenant_members.location_scope is either "ALL" or a list of location IDs.
// A staff member limited to some locations must not see or change rows at
// other locations. Rows without a location (locationId null) stay visible.
//
// Two layers:
//  1. `locationScopeGuard` (Express middleware) runs before every
//     /api/tenants/:tenantId/<resource>/:id... route. It loads the row's
//     locationId and answers 404 when it is out of scope, and on writes it
//     rejects a body that points at an out-of-scope location, session,
//     enrollment or vehicle. Every item route is covered without editing it.
//  2. List routes filter their results with `filterToScope`.

import type { NextFunction, Request, Response } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db";
import {
  enrollments,
  scheduleSessions,
  vehicles,
  scheduleOfferings,
  instructorAvailability,
  bookings,
  payments,
} from "@shared/schema";
import { getTenantAccess, type TenantAccess } from "./tenant-access";

/** Location IDs the caller may see, or null for every location. */
export function allowedLocationIds(access: TenantAccess | null | undefined): Set<number> | null {
  if (!access) return null;
  if (access.roles.includes("tenant_admin") || access.roles.includes("platform_admin")) return null;
  // Scope limits staff. Student/parent rows default to "ALL" and their
  // routes are already restricted to their own enrollments.
  const staffRows = access.memberships.filter((m) => m.role === "office_manager" || m.role === "instructor");
  if (staffRows.length === 0) return null;
  const ids = new Set<number>();
  for (const m of staffRows) {
    const scope = m.locationScope;
    if (scope == null || scope === "ALL" || !Array.isArray(scope)) return null;
    for (const id of scope) if (Number.isInteger(id)) ids.add(id);
  }
  return ids;
}

export function inScope(scope: Set<number> | null, locationId: number | null | undefined): boolean {
  return scope === null || locationId == null || scope.has(locationId);
}

export function filterToScope<T>(
  scope: Set<number> | null,
  rows: T[],
  locationOf: (row: T) => number | null | undefined = (r: any) => r?.locationId,
): T[] {
  if (scope === null) return rows;
  return rows.filter((r) => inScope(scope, locationOf(r)));
}

/** Scope for the current request's caller in `tenantId` (null = unrestricted). */
export async function scopeFor(req: any, tenantId: number): Promise<Set<number> | null> {
  const userId = req.user?.claims?.sub;
  if (!userId) return null;
  return allowedLocationIds(await getTenantAccess(tenantId, userId));
}

type Loader = (tenantId: number, id: number) => Promise<{ found: boolean; locationId: number | null }>;

async function one(q: Promise<Array<{ locationId: number | null }>>) {
  const [row] = await q;
  return row ? { found: true, locationId: row.locationId } : { found: false, locationId: null };
}

const sessionLoc: Loader = (t, id) =>
  one(db.select({ locationId: scheduleSessions.locationId }).from(scheduleSessions)
    .where(and(eq(scheduleSessions.id, id), eq(scheduleSessions.tenantId, t))));
const enrollmentLoc: Loader = (t, id) =>
  one(db.select({ locationId: enrollments.locationId }).from(enrollments)
    .where(and(eq(enrollments.id, id), eq(enrollments.tenantId, t))));
const vehicleLoc: Loader = (t, id) =>
  one(db.select({ locationId: vehicles.locationId }).from(vehicles)
    .where(and(eq(vehicles.id, id), eq(vehicles.tenantId, t))));

const LOADERS: Record<string, Loader> = {
  enrollments: enrollmentLoc,
  sessions: sessionLoc,
  vehicles: vehicleLoc,
  "schedule-offerings": (t, id) =>
    one(db.select({ locationId: scheduleOfferings.locationId }).from(scheduleOfferings)
      .where(and(eq(scheduleOfferings.id, id), eq(scheduleOfferings.tenantId, t)))),
  availability: (t, id) =>
    one(db.select({ locationId: instructorAvailability.locationId }).from(instructorAvailability)
      .where(and(eq(instructorAvailability.id, id), eq(instructorAvailability.tenantId, t)))),
  bookings: (t, id) =>
    one(db.select({ locationId: scheduleSessions.locationId }).from(bookings)
      .innerJoin(scheduleSessions, eq(bookings.sessionId, scheduleSessions.id))
      .where(and(eq(bookings.id, id), eq(bookings.tenantId, t)))),
  payments: async (t, id) => {
    const [p] = await db.select({ enrollmentId: payments.enrollmentId, cartId: payments.cartId }).from(payments)
      .where(and(eq(payments.id, id), eq(payments.tenantId, t)));
    if (!p) return { found: false, locationId: null };
    if (p.enrollmentId) return enrollmentLoc(t, p.enrollmentId);
    if (p.cartId) {
      return one(db.select({ locationId: enrollments.locationId }).from(enrollments)
        .where(and(eq(enrollments.cartId, p.cartId), eq(enrollments.tenantId, t))).limit(1));
    }
    return { found: true, locationId: null };
  },
};

// Body fields that point at a located row; checked on every write.
const BODY_REFS: Array<[string, Loader | "location"]> = [
  ["locationId", "location"],
  ["sessionId", sessionLoc],
  ["newSessionId", sessionLoc],
  ["enrollmentId", enrollmentLoc],
  ["vehicleId", vehicleLoc],
  ["newVehicleId", vehicleLoc],
];

const WRITE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Mounted at "/api/tenants/:tenantId". `req.path` is the rest of the URL,
 * e.g. "/sessions/12/cancel".
 */
export async function locationScopeGuard(req: Request, res: Response, next: NextFunction) {
  try {
    const tenantId = parseInt((req.params as any).tenantId, 10);
    if (!Number.isFinite(tenantId)) return next();
    const scope = await scopeFor(req, tenantId);
    if (scope === null) return next();

    const [resource, rawId] = req.path.split("/").filter(Boolean);
    const loader = resource ? LOADERS[resource] : undefined;
    if (loader && rawId && /^\d+$/.test(rawId)) {
      const row = await loader(tenantId, parseInt(rawId, 10));
      if (row.found && !inScope(scope, row.locationId)) {
        return res.status(404).json({ message: "Not found" });
      }
    }

    if (WRITE.has(req.method) && req.body && typeof req.body === "object") {
      for (const [field, check] of BODY_REFS) {
        const value = (req.body as any)[field];
        if (value == null || value === "") continue;
        const id = Number(value);
        if (!Number.isInteger(id)) continue;
        const locationId = check === "location" ? id : (await check(tenantId, id)).locationId;
        if (!inScope(scope, locationId)) {
          return res.status(403).json({ message: "That location is outside your access" });
        }
      }
      const sessionIds = (req.body as any).sessionIds;
      if (Array.isArray(sessionIds) && sessionIds.length > 0) {
        const ids = sessionIds.map(Number).filter(Number.isInteger);
        const rows = await db.select({ locationId: scheduleSessions.locationId }).from(scheduleSessions)
          .where(and(eq(scheduleSessions.tenantId, tenantId), inArray(scheduleSessions.id, ids)));
        if (rows.some((r) => !inScope(scope, r.locationId))) {
          return res.status(403).json({ message: "That location is outside your access" });
        }
      }
    }
    next();
  } catch (err) {
    next(err);
  }
}
