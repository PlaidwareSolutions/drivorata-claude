// Shared seed for the access-control tests (SEC-1..SEC-4): one school with
// two locations and a member for every role, plus enrollments, sessions,
// bookings, payments and credits to read. Not a test file itself (the runner
// only picks up server/__tests__/*.test.ts).

import express from "express";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { inArray, eq } from "drizzle-orm";
import { registerRoutes } from "../../routes";
import { db } from "../../db";
import {
  users,
  tenants,
  tenantMembers,
  locations,
  packages,
  enrollments,
  scheduleSessions,
  bookings,
  payments,
  creditLedger,
  vehicles,
} from "@shared/schema";

export async function startServer(): Promise<{ server: Server; baseUrl: string }> {
  const app = express();
  app.use(express.json());
  const server = createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen({ port: 0, host: "127.0.0.1" }, () => resolve()));
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

export function asUser(userId: string, email?: string) {
  return {
    "Content-Type": "application/json",
    "x-test-user-id": userId,
    "x-test-user-email": email ?? `${userId}@access-test.local`,
  };
}

const ROLES = [
  "admin",
  "office",
  "officeLoc1",
  "instructor",
  "instructor2",
  "studentA",
  "studentB",
  "parentA",
  "dual",
  "disabledAdmin",
  "outsider",
] as const;
export type FixtureUser = (typeof ROLES)[number];

export interface School {
  tenantId: number;
  loc1: number;
  loc2: number;
  packageId: number;
  user: Record<FixtureUser, string>;
  enrollmentA: number;
  enrollmentB: number;
  enrollmentLoc2: number;
  sessionMine: number; // taught by `instructor`, at loc1
  sessionOther: number; // taught by `instructor2`, at loc2
  sessionLoc2Open: number; // capacity 1, loc2, nobody booked
  bookingA: number; // studentA on sessionMine
  vehicleLoc1: number;
  vehicleLoc2: number;
  as(u: FixtureUser): Record<string, string>;
  cleanup(): Promise<void>;
}

let seq = 0;

export async function seedSchool(label: string): Promise<School> {
  const tag = `${label}-${Date.now()}-${++seq}`;
  const [tenant] = await db.insert(tenants).values({ name: `Access ${tag}`, slug: `access-${tag}` }).returning();
  const tenantId = tenant.id;

  const [l1] = await db.insert(locations).values({ tenantId, name: "Plano", address: "1 A St", city: "Plano", state: "TX", zip: "75023" }).returning();
  const [l2] = await db.insert(locations).values({ tenantId, name: "Frisco", address: "2 B St", city: "Frisco", state: "TX", zip: "75035" }).returning();

  const [pkg] = await db.insert(packages).values({
    tenantId, name: "Teen", price: 42500, classroomHoursRequired: 0, driveHoursRequired: 0,
    active: true, locationScopeMode: "ALL_LOCATIONS",
  } as any).returning();

  const user = Object.fromEntries(ROLES.map((r) => [r, `acc-${r}-${tag}`])) as Record<FixtureUser, string>;
  await db.insert(users).values(ROLES.map((r) => ({
    id: user[r], email: `${user[r]}@access-test.local`, firstName: r, lastName: "Test",
  })));

  // `dual`'s instructor row is inserted first so a "first row wins" lookup
  // would see only the instructor role.
  await db.insert(tenantMembers).values([
    { tenantId, userId: user.admin, role: "tenant_admin", status: "ACTIVE", active: true },
    { tenantId, userId: user.office, role: "office_manager", status: "ACTIVE", active: true },
    { tenantId, userId: user.officeLoc1, role: "office_manager", status: "ACTIVE", active: true, locationScope: [l1.id] },
    { tenantId, userId: user.instructor, role: "instructor", status: "ACTIVE", active: true },
    { tenantId, userId: user.instructor2, role: "instructor", status: "ACTIVE", active: true },
    { tenantId, userId: user.studentA, role: "student", status: "ACTIVE", active: true },
    { tenantId, userId: user.studentB, role: "student", status: "ACTIVE", active: true },
    { tenantId, userId: user.parentA, role: "parent", status: "ACTIVE", active: true },
    { tenantId, userId: user.dual, role: "instructor", status: "ACTIVE", active: true },
    { tenantId, userId: user.disabledAdmin, role: "tenant_admin", status: "DISABLED", active: false },
  ] as any);
  await db.insert(tenantMembers).values({ tenantId, userId: user.dual, role: "tenant_admin", status: "ACTIVE", active: true });

  const enrollmentBase = { tenantId, packageId: pkg.id, status: "confirmed" as const, amountPaid: 42500, priceSnapshotCents: 42500 };
  const [eA] = await db.insert(enrollments).values({
    ...enrollmentBase, userId: user.studentA, locationId: l1.id, firstName: "Ann", lastName: "A",
    email: `${user.studentA}@access-test.local`, parentEmail: `${user.parentA}@access-test.local`,
  }).returning();
  const [eB] = await db.insert(enrollments).values({
    ...enrollmentBase, userId: user.studentB, locationId: l1.id, firstName: "Bob", lastName: "B",
    email: `${user.studentB}@access-test.local`,
  }).returning();
  const [eL2] = await db.insert(enrollments).values({
    ...enrollmentBase, userId: user.studentB, locationId: l2.id, firstName: "Bob", lastName: "B",
    email: `${user.studentB}@access-test.local`,
  }).returning();

  for (const e of [eA, eB, eL2]) {
    await db.insert(creditLedger).values([
      { tenantId, enrollmentId: e.id, type: "DRIVE", delta: 10, reason: "PACKAGE_GRANT", refId: `grant-${e.id}` },
      { tenantId, enrollmentId: e.id, type: "CLASSROOM", delta: 10, reason: "PACKAGE_GRANT", refId: `grant-c-${e.id}` },
    ] as any);
    await db.insert(payments).values({ tenantId, enrollmentId: e.id, provider: "CASH", status: "COMPLETED", amountCents: 42500 } as any);
  }

  const start = new Date(Date.now() + 14 * 24 * 3600 * 1000);
  const end = new Date(start.getTime() + 3600 * 1000);
  const [sMine] = await db.insert(scheduleSessions).values({
    tenantId, locationId: l1.id, instructorId: user.instructor, type: "CLASSROOM", capacity: 5, bookedCount: 1, startAt: start, endAt: end,
  } as any).returning();
  const [sOther] = await db.insert(scheduleSessions).values({
    tenantId, locationId: l2.id, instructorId: user.instructor2, type: "CLASSROOM", capacity: 5, startAt: start, endAt: end,
  } as any).returning();
  const [sOpen] = await db.insert(scheduleSessions).values({
    tenantId, locationId: l2.id, instructorId: user.instructor2, type: "CLASSROOM", capacity: 1, startAt: start, endAt: end,
  } as any).returning();

  const [bA] = await db.insert(bookings).values({
    tenantId, enrollmentId: eA.id, sessionId: sMine.id, userId: user.studentA, status: "BOOKED", creditType: "CLASSROOM", creditAmount: 1,
  } as any).returning();

  const [v1] = await db.insert(vehicles).values({ tenantId, locationId: l1.id, name: "Car 1" } as any).returning();
  const [v2] = await db.insert(vehicles).values({ tenantId, locationId: l2.id, name: "Car 2" } as any).returning();

  return {
    tenantId, loc1: l1.id, loc2: l2.id, packageId: pkg.id, user,
    enrollmentA: eA.id, enrollmentB: eB.id, enrollmentLoc2: eL2.id,
    sessionMine: sMine.id, sessionOther: sOther.id, sessionLoc2Open: sOpen.id,
    bookingA: bA.id, vehicleLoc1: v1.id, vehicleLoc2: v2.id,
    as: (u) => asUser(user[u]),
    async cleanup() {
      await db.delete(tenants).where(eq(tenants.id, tenantId));
      await db.delete(users).where(inArray(users.id, Object.values(user)));
    },
  };
}
