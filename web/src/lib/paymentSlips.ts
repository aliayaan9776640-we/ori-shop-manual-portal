import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Payment slips live in a private bucket. The order stores a reference such as
 * "private-slip:<login id>/payment-slips/123.jpg" instead of a public link, and
 * the slip is opened through a link that works for a few minutes only.
 */
const SLIP_BUCKET = "payment-slips";
const SLIP_PREFIX = "private-slip:";
const LINK_SECONDS = 300;

export const isPrivateSlip = (value: string): boolean =>
  value.startsWith(SLIP_PREFIX);

/** Upload a slip as the signed-in user. Returns the reference to store. */
export async function uploadPaymentSlip(
  client: SupabaseClient,
  key: string,
  file: File
): Promise<{ value: string; error: string | null }> {
  const { data } = await client.auth.getSession();
  const uid = data.session?.user.id;
  if (!uid) return { value: "", error: "Please sign in before uploading a payment slip." };
  const path = `${uid}/${key}`;
  const { error } = await client.storage
    .from(SLIP_BUCKET)
    .upload(path, file, { contentType: file.type, upsert: false });
  if (error) return { value: "", error: error.message || "Upload failed" };
  return { value: `${SLIP_PREFIX}${path}`, error: null };
}

/** A link the browser can open. Older slips that hold a normal link are returned unchanged. */
export async function paymentSlipUrl(
  client: SupabaseClient,
  value: string
): Promise<string | null> {
  if (!isPrivateSlip(value)) return value;
  const { data, error } = await client.storage
    .from(SLIP_BUCKET)
    .createSignedUrl(value.slice(SLIP_PREFIX.length), LINK_SECONDS);
  return error ? null : data.signedUrl;
}
