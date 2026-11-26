"use client";

import { useEffect, useMemo, useState } from "react";
import { BillstratoClient, type Offering } from "@billstrato/sdk/client";
import { BillstratoProvider, Entitlement } from "@billstrato/sdk/react";

export default function PricingPage() {
  const client = useMemo(
    () =>
      new BillstratoClient({
        publishableKey: process.env.NEXT_PUBLIC_BILLSTRATO_PUBLISHABLE_KEY!,
        customerToken: () => fetch("/api/billstrato/token").then((r) => r.text()),
      }),
    [],
  );
  return (
    <BillstratoProvider client={client}>
      <Entitlement id="pro" fallback={<Paywall client={client} />}>
        <p>You have Pro. <button onClick={() => client.manageSubscription({ returnUrl: location.href })}>Manage subscription</button></p>
      </Entitlement>
    </BillstratoProvider>
  );
}

function Paywall({ client }: { client: BillstratoClient }) {
  const [offering, setOffering] = useState<Offering | null>(null);
  useEffect(() => {
    void client.getOffering().then(setOffering);
  }, [client]);
  if (!offering) return null;
  return (
    <ul>
      {offering.packages.map((p) => (
        <li key={p.identifier}>
          {p.product.name}: {(p.amount_minor / 100).toFixed(2)} {p.currency}
          {p.interval ? ` / ${p.interval}` : ""}
          <button onClick={() => client.startCheckout({ priceId: p.price_id, successUrl: `${location.origin}/thanks`, cancelUrl: location.href })}>Buy</button>
        </li>
      ))}
    </ul>
  );
}
