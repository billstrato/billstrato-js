"use client";

import { useEffect, useState } from "react";
import { BillstratoClient } from "@billstrato/sdk/client";

const client = new BillstratoClient({
  publishableKey: process.env.NEXT_PUBLIC_BILLSTRATO_PUBLISHABLE_KEY!,
  customerToken: () => fetch("/api/billstrato/token").then((r) => r.text()),
});

export default function ThanksPage() {
  const [state, setState] = useState<"waiting" | "active" | "slow">("waiting");
  useEffect(() => {
    // The provider's webhook can arrive a few seconds after the redirect.
    void client.waitForEntitlement("pro", { timeoutMs: 30_000 }).then((ok) => setState(ok ? "active" : "slow"));
  }, []);
  if (state === "waiting") return <p>Confirming your payment…</p>;
  if (state === "slow") return <p>Your payment is on its way. Pro unlocks as soon as the provider confirms it, usually within a minute.</p>;
  return <p>Welcome to Pro.</p>;
}
