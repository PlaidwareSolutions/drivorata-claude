// AUTH-1: password links go only to the account's own inbox. Nobody gets a
// shared default password, and no response ever carries a reset token.
import crypto from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { passwordResetTokens } from "@shared/schema";
import { platformBaseUrl } from "../lib/request";
import { accountMail } from "../email-service";

/** The old shared default. Signing in with it is refused everywhere. */
export const RETIRED_DEFAULT_PASSWORD = "password123";

/** Make a one-use link for this user, replacing any unused one. */
export async function issuePasswordLink(userId: string, hours: number): Promise<string> {
  await db.update(passwordResetTokens)
    .set({ used: true })
    .where(and(eq(passwordResetTokens.userId, userId), eq(passwordResetTokens.used, false)));
  const token = crypto.randomBytes(32).toString("hex");
  await db.insert(passwordResetTokens).values({ userId, token, expiresAt: new Date(Date.now() + hours * 3600000) });
  return `${platformBaseUrl()}/reset-password?token=${token}`;
}

/** Forgot password: a 1-hour link by email. */
export async function emailResetLink(user: { id: string; email: string | null }) {
  if (!user.email) return;
  const link = await issuePasswordLink(user.id, 1);
  await accountMail.send({
    to: user.email,
    subject: "Reset your Drivorata password",
    body: `Someone asked to reset the password for this email on Drivorata.\n\nSet a new password here (the link works for 1 hour, once):\n${link}\n\nIf it wasn't you, ignore this email; your password stays the same.`,
  });
}

/** A new staff member: a 7-day link to set their first password. */
export async function emailWelcomeLink(user: { id: string; email: string | null }, where: string, opts: { learnLink?: boolean } = {}) {
  if (!user.email) return;
  const link = await issuePasswordLink(user.id, 24 * 7);
  const learn = opts.learnLink ? `\n\nNew to Drivorata? Short lessons, a few minutes each, are at ${platformBaseUrl()}/admin/learn once you're signed in.` : "";
  await accountMail.send({
    to: user.email,
    subject: `You've been added to ${where} on Drivorata`,
    body: `You've been added to ${where} on Drivorata.\n\nSet your password here (the link works for 7 days, once):\n${link}\n\nThen sign in at ${platformBaseUrl()}/login with this email. If the link has expired, use "Forgot password?" on the sign-in page.${learn}`,
  });
}
