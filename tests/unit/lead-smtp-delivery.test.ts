import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  select: vi.fn(),
  sendMail: vi.fn(),
  createTransport: vi.fn()
}));

vi.mock("@/db", () => ({ getDb: () => ({ update: mocks.update, select: mocks.select }) }));
vi.mock("nodemailer", () => ({ default: { createTransport: mocks.createTransport } }));

import { sendLeadEmail } from "@/features/lead-form/smtp-delivery";

const leadId = "00000000-0000-4000-8000-000000000001";
const message = {
  from: "info@lichtsaum.com",
  to: "customer@example.test",
  replyTo: "info@lichtsaum.com",
  subject: "LICHTSAUM test",
  text: "Text",
  html: "<p>Text</p>"
};

function mockClaim(claimed: boolean) {
  const set = vi.fn(() => ({
    where: () => ({ returning: async () => claimed ? [{ id: 1 }] : [] })
  }));
  mocks.update.mockReturnValueOnce({ set });
  return set;
}

function mockRecordedState(state: "accepted" | "sending") {
  mocks.select.mockReturnValueOnce({ from: () => ({
    where: () => ({ limit: async () => [{ state }] })
  }) });
}

function mockWriteState() {
  const set = vi.fn(() => ({ where: async () => [] }));
  mocks.update.mockReturnValueOnce({ set });
  return set;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("IONOS_SMTP_PASSWORD", "smtp-test-password");
  mocks.createTransport.mockReturnValue({ sendMail: mocks.sendMail });
});
afterEach(() => vi.unstubAllEnvs());

describe("IONOS lead delivery", () => {
  it("claims the email before sending and records SMTP acceptance", async () => {
    const claimed = mockClaim(true);
    const recorded = mockWriteState();
    mocks.sendMail.mockResolvedValueOnce({ accepted: [message.to], messageId: "example-id" });

    await expect(sendLeadEmail(leadId, "customer", message)).resolves.toBe("example-id");
    expect(claimed).toHaveBeenCalledWith({ customerEmailState: "sending" });
    expect(mocks.createTransport).toHaveBeenCalledWith(expect.objectContaining({
      host: "smtp.ionos.de", port: 465, secure: true,
      auth: { user: "info@lichtsaum.com", pass: "smtp-test-password" }
    }));
    expect(mocks.sendMail).toHaveBeenCalledWith({
      ...message, messageId: `<lead-customer-${leadId}@lichtsaum.com>`
    });
    expect(recorded).toHaveBeenCalledWith({ customerEmailState: "accepted" });
    expect(claimed.mock.invocationCallOrder[0]).toBeLessThan(mocks.sendMail.mock.invocationCallOrder[0]!);
    expect(mocks.sendMail.mock.invocationCallOrder[0]).toBeLessThan(recorded.mock.invocationCallOrder[0]!);
  });

  it("does not start SMTP again for an accepted or already claimed message", async () => {
    mockClaim(false);
    mockRecordedState("accepted");
    await expect(sendLeadEmail(leadId, "manager", message)).resolves.toBeUndefined();
    mockClaim(false);
    mockRecordedState("sending");
    await expect(sendLeadEmail(leadId, "manager", message)).rejects.toThrow("needs delivery verification");
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it("releases a claim when the connection times out before a message can be sent", async () => {
    mockClaim(true);
    const released = mockWriteState();
    mocks.sendMail.mockRejectedValueOnce({ code: "ETIMEDOUT", timeoutType: "CONNECT_TIMEOUT" });
    await expect(sendLeadEmail(leadId, "manager", message)).rejects.toThrow("did not confirm");
    expect(released).toHaveBeenCalledWith({ managerEmailState: "pending" });
  });

  it("allows retry after explicit rejection and keeps the claim on an uncertain disconnect", async () => {
    mockClaim(true);
    const released = mockWriteState();
    mocks.sendMail.mockRejectedValueOnce({ responseCode: 451 });
    await expect(sendLeadEmail(leadId, "manager", message)).rejects.toThrow("did not confirm");
    expect(released).toHaveBeenCalledWith({ managerEmailState: "pending" });

    mocks.update.mockClear();
    mockClaim(true);
    mocks.sendMail.mockRejectedValueOnce({ code: "ETIMEDOUT", command: "DATA" });
    await expect(sendLeadEmail(leadId, "manager", message)).rejects.toThrow("did not confirm");
    expect(mocks.update).toHaveBeenCalledOnce();
  });
});
