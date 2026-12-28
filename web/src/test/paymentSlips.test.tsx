import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { paymentSlipUrl, uploadPaymentSlip } from "@/lib/paymentSlips";
import PaymentSlipLink from "@/components/PaymentSlipLink";

const fakeClient = (uid: string | null, fail = false) => {
  const upload = vi.fn(async () => ({ error: fail ? { message: "refused" } : null }));
  const createSignedUrl = vi.fn(async (path: string) =>
    fail ? { data: null, error: { message: "refused" } } : { data: { signedUrl: `https://x/sign/${path}` }, error: null }
  );
  const from = vi.fn(() => ({ upload, createSignedUrl }));
  const client = {
    auth: { getSession: async () => ({ data: { session: uid ? { user: { id: uid } } : null } }) },
    storage: { from },
  } as unknown as SupabaseClient;
  return { client, from, upload };
};
const file = new File(["x"], "slip.png", { type: "image/png" });

describe("payment slips", () => {
  it("stores the slip in the private bucket under the user's own id", async () => {
    const f = fakeClient("u1");
    expect(await uploadPaymentSlip(f.client, "online/1.png", file)).toEqual({ value: "private-slip:u1/online/1.png", error: null });
    expect(f.from).toHaveBeenCalledWith("payment-slips");
    expect(f.upload).toHaveBeenCalledWith("u1/online/1.png", file, expect.anything());
  });
  it("needs a signed-in user", async () => {
    const f = fakeClient(null);
    expect((await uploadPaymentSlip(f.client, "a.png", file)).error).toMatch(/sign in/i);
    expect(f.upload).not.toHaveBeenCalled();
  });
  it("keeps old links and signs private ones", async () => {
    expect(await paymentSlipUrl(fakeClient("u1").client, "https://old/slip.jpg")).toBe("https://old/slip.jpg");
    expect(await paymentSlipUrl(fakeClient("u1").client, "private-slip:u1/a.png")).toBe("https://x/sign/u1/a.png");
    expect(await paymentSlipUrl(fakeClient("u1", true).client, "private-slip:u2/a.png")).toBeNull();
  });
  it("opens a private slip in a new tab", async () => {
    const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    render(<PaymentSlipLink client={fakeClient("u1").client} value="private-slip:u1/a.png">View payment slip</PaymentSlipLink>);
    fireEvent.click(screen.getByText("View payment slip"));
    await waitFor(() => expect(tab.location.href).toBe("https://x/sign/u1/a.png"));
    open.mockRestore();
  });
});
