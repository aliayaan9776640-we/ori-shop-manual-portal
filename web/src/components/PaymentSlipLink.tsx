import type { ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { toast } from "sonner";
import { isPrivateSlip, paymentSlipUrl } from "@/lib/paymentSlips";

export default function PaymentSlipLink({
  client,
  value,
  className,
  children,
}: {
  client: SupabaseClient;
  value: string;
  className?: string;
  children: ReactNode;
}): JSX.Element {
  const open = async (e: React.MouseEvent): Promise<void> => {
    if (!isPrivateSlip(value)) return;
    e.preventDefault();
    // Open the tab now: browsers block tabs opened after waiting for the server.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    const url = await paymentSlipUrl(client, value);
    if (!url) {
      tab?.close();
      toast.error("Could not open payment slip");
    } else if (tab) {
      tab.location.href = url;
    } else {
      window.location.href = url;
    }
  };

  return (
    <a
      href={isPrivateSlip(value) ? "#" : value}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => void open(e)}
      className={className}
    >
      {children}
    </a>
  );
}
