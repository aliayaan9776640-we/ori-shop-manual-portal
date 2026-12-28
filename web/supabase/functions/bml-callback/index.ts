// @ts-nocheck

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

/*
  Decide from the bank's own transaction record (GET transaction).
  State names: https://bankofmaldives.stoplight.io/docs/bml-connect ("Redirect Method").
  - paid:    state is exactly CONFIRMED, and it is this order's transaction,
             for this order's full amount, in our currency.
  - failed:  the bank says this transaction can no longer be paid.
  - review:  the bank confirmed something that does not match the order.
  - waiting: anything else, including a state we do not know.
*/
const CLOSED_STATES = ["CANCELLED", "FAILED", "VOIDED", "REFUNDED"];

export function decidePayment(
  tx: any,
  expected: { orderId: string; transactionId: string; amount: number; currency: string }
): { result: "paid" | "failed" | "review" | "waiting"; problems: string[] } {
  const problems: string[] = [];
  if (tx?.id !== expected.transactionId) problems.push("transaction");
  if (tx?.localId !== expected.orderId) problems.push("order_reference");
  if (tx?.currency !== expected.currency) problems.push("currency");
  if (
    typeof tx?.amount !== "number" ||
    !(expected.amount > 0) ||
    tx.amount !== expected.amount
  ) {
    problems.push("amount");
  }

  if (tx?.state === "CONFIRMED") {
    return { result: problems.length ? "review" : "paid", problems };
  }

  const isThisOrder =
    !problems.includes("transaction") && !problems.includes("order_reference");
  if (CLOSED_STATES.includes(tx?.state) && isThisOrder) {
    return { result: "failed", problems };
  }

  return { result: "waiting", problems };
}

const isSettled = (order: any) =>
  ["paid", "approved"].includes(order?.payment_status);

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const bmlApiKey = Deno.env.get("BML_API_KEY") || "";
  const currency = Deno.env.get("BML_CURRENCY") || "MVR";
  const siteUrl = Deno.env.get("SITE_URL") || "https://www.oribarakah.com";

  const successPage = `${siteUrl}/payment-success`;
  const failedPage = `${siteUrl}/payment-failed`;

  try {
    const url = new URL(req.url);

    const orderId = url.searchParams.get("order_id");
    const requestedOrderType = url.searchParams.get("order_type") || "preorder";

    if (!supabaseUrl || !serviceRoleKey || !bmlApiKey) {
      console.error("Missing callback environment variables");
      return Response.redirect(`${failedPage}?reason=config_error`, 302);
    }

    if (!orderId) {
      return Response.redirect(`${failedPage}?reason=missing_order_id`, 302);
    }

    if (!["online", "preorder"].includes(requestedOrderType)) {
      return Response.redirect(`${failedPage}?reason=invalid_order_type`, 302);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey);

    let tableName =
      requestedOrderType === "online" ? "online_orders" : "preorder_orders";

    let { data: order, error: orderError } = await supabase
      .from(tableName)
      .select("*")
      .eq("id", orderId)
      .maybeSingle();

    /*
      Safety fallback:
      If BML returns with missing/wrong order_type,
      try the other order table before failing.
    */
    if (!order?.bml_transaction_id) {
      const fallbackTable =
        tableName === "online_orders" ? "preorder_orders" : "online_orders";

      const fallback = await supabase
        .from(fallbackTable)
        .select("*")
        .eq("id", orderId)
        .maybeSingle();

      if (fallback.data?.bml_transaction_id) {
        tableName = fallbackTable;
        order = fallback.data;
        orderError = fallback.error;
      }
    }

    const finalOrderType = tableName === "online_orders" ? "online" : "preorder";

    if (orderError || !order?.bml_transaction_id) {
      console.error("Order not found or missing BML transaction id:", {
        orderId,
        requestedOrderType,
        tableName,
        orderError,
      });

      return Response.redirect(
        `${failedPage}?reason=order_not_found&order_id=${encodeURIComponent(
          orderId
        )}&order_type=${encodeURIComponent(requestedOrderType)}`,
        302
      );
    }

    const goTo = (page: string, reason?: string) =>
      Response.redirect(
        `${page}?from=bml_callback_v3&order_id=${encodeURIComponent(
          orderId
        )}&order_type=${encodeURIComponent(finalOrderType)}${
          reason ? `&reason=${reason}` : ""
        }`,
        302
      );

    // Already paid: a repeated callback changes nothing.
    if (isSettled(order)) return goTo(successPage);

    const bmlTransactionId = order.bml_transaction_id;

    const bmlStatusUrl = `https://api.merchants.bankofmaldives.com.mv/public/transactions/${encodeURIComponent(
      bmlTransactionId
    )}`;

    let bmlRes = await fetch(bmlStatusUrl, {
      method: "GET",
      headers: {
        Authorization: bmlApiKey.trim(),
        "Content-Type": "application/json",
      },
    });

    let bmlData = await bmlRes.json().catch(() => ({}));

    /*
      Fallback:
      Some API setups expect Bearer format.
      Try it only if raw API key failed.
    */
    if (!bmlRes.ok && bmlRes.status === 401) {
      bmlRes = await fetch(bmlStatusUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${bmlApiKey.trim()}`,
          "Content-Type": "application/json",
        },
      });

      bmlData = await bmlRes.json().catch(() => ({}));
    }

    // No answer from the bank tells us nothing, so the order stays as it is.
    if (!bmlRes.ok) {
      console.error("BML status check failed:", bmlRes.status);
      return goTo(failedPage, "bml_status_check_failed");
    }

    const { result, problems } = decidePayment(bmlData, {
      orderId: order.id,
      transactionId: bmlTransactionId,
      // Same calculation as create-bml-payment. BML amounts are in laari (cents).
      amount: Math.round(
        Number(
          tableName === "online_orders"
            ? order.total ?? order.subtotal ?? 0
            : order.agreed_price ?? 0
        ) * 100
      ),
      currency,
    });

    console.log("BML STATUS:", { orderId, state: bmlData?.state, result, problems });

    const statusColumn = tableName === "online_orders" ? "status" : "order_status";
    const currentStatus = order[statusColumn];
    const isNew = [null, "pending", "payment_pending"].includes(currentStatus);
    const changes: Record<string, unknown> = { bml_raw_response: bmlData };

    if (result === "paid") {
      changes.payment_status = tableName === "online_orders" ? "paid" : "approved";
      changes.bml_paid_at = new Date().toISOString();
      // Never move an order that staff have already handled.
      if (tableName === "preorder_orders" && isNew) changes.order_status = "accepted";
    } else if (result === "failed") {
      changes.payment_status = "failed";
      if (isNew) changes[statusColumn] = "cancelled";
    }

    // Only while it is still unpaid and still on this bank transaction, so two
    // callbacks at the same moment cannot undo each other.
    let update = supabase
      .from(tableName)
      .update(changes)
      .eq("id", orderId)
      .eq("bml_transaction_id", bmlTransactionId)
      .or("payment_status.is.null,payment_status.not.in.(paid,approved)");
    update =
      currentStatus === null
        ? update.is(statusColumn, null)
        : update.eq(statusColumn, currentStatus);
    const { data: updated, error: updateError } = await update.select("id");

    if (updateError) {
      console.error("Order update failed:", updateError.message);
      return goTo(failedPage, "update_failed");
    }

    if (!updated?.length) {
      // Something else changed the order meanwhile. Show what is true now.
      const { data: latest } = await supabase
        .from(tableName)
        .select("payment_status")
        .eq("id", orderId)
        .maybeSingle();
      return isSettled(latest)
        ? goTo(successPage)
        : goTo(failedPage, "try_again");
    }

    if (result === "paid") return goTo(successPage);
    return goTo(
      failedPage,
      result === "review" ? "payment_needs_review" : result === "failed" ? "incomplete" : "waiting"
    );
  } catch (error) {
    console.error("BML callback error:", error);

    return Response.redirect(`${failedPage}?reason=error`, 302);
  }
});