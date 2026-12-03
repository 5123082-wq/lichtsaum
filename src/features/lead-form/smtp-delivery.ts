import "server-only";

import { and, eq } from "drizzle-orm";
import nodemailer from "nodemailer";

import { siteConfig } from "@/config/site";
import { getDb } from "@/db";
import { leads } from "@/db/schema";

type LeadEmailKind = "manager" | "customer";
type LeadEmail = {
  from: string;
  to: string;
  replyTo: string;
  subject: string;
  text: string;
  html: string;
};

function smtpExplicitlyRejected(error: unknown) {
  if (!error || typeof error !== "object") return false;

  const { code, originalCode, responseCode, timeoutType } = error as {
    code?: string;
    originalCode?: string;
    responseCode?: number;
    timeoutType?: string;
  };
  return code === "EAUTH" || code === "EDNS" || originalCode === "ECONNREFUSED" ||
    timeoutType === "CONNECT_TIMEOUT" || timeoutType === "GREETING_TIMEOUT" ||
    (typeof responseCode === "number" && responseCode >= 400 && responseCode < 600);
}

export async function sendLeadEmail(
  leadId: string,
  kind: LeadEmailKind,
  message: LeadEmail
) {
  const password = process.env.IONOS_SMTP_PASSWORD;
  if (!password) throw new Error("IONOS_SMTP_PASSWORD is required for lead email.");

  const stateField = kind === "manager" ? "managerEmailState" : "customerEmailState";
  const state = leads[stateField];
  const db = getDb();
  const [claimed] = await db.update(leads)
    .set({ [stateField]: "sending" })
    .where(and(eq(leads.leadId, leadId), eq(state, "pending")))
    .returning({ id: leads.id });

  if (!claimed) {
    const [existing] = await db.select({ state }).from(leads)
      .where(eq(leads.leadId, leadId)).limit(1);
    if (existing?.state === "accepted") return;
    throw new Error("Lead email is already in progress or needs delivery verification.");
  }

  const transport = nodemailer.createTransport({
    host: "smtp.ionos.de",
    port: 465,
    secure: true,
    auth: { user: siteConfig.legal.email, pass: password },
    connectionTimeout: 8_000,
    greetingTimeout: 8_000,
    socketTimeout: 12_000,
    disableFileAccess: true,
    disableUrlAccess: true
  });

  let result;
  try {
    result = await transport.sendMail({
      ...message,
      messageId: `<lead-${kind}-${leadId}@lichtsaum.com>`
    });
  } catch (error) {
    // A disconnect after DATA can hide a successful delivery. Only release a
    // claim on a known setup failure or an explicit SMTP rejection.
    if (smtpExplicitlyRejected(error)) {
      await db.update(leads).set({ [stateField]: "pending" })
        .where(and(eq(leads.id, claimed.id), eq(state, "sending")));
    }
    throw new Error("IONOS did not confirm acceptance of the lead email.");
  }

  if (result.accepted.length !== 1) {
    throw new Error("IONOS did not confirm acceptance of the lead email.");
  }

  await db.update(leads).set({ [stateField]: "accepted" })
    .where(and(eq(leads.id, claimed.id), eq(state, "sending")));

  return result.messageId;
}
