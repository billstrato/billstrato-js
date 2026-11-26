import { Fragment, createContext, createElement, useContext, useEffect, useState, type ReactNode } from "react";
import type { BillstratoClient } from "./client.js";
import type { ClientCustomerInfo, Entitlement } from "./types.js";

const Ctx = createContext<BillstratoClient | null>(null);

/** Puts one BillstratoClient at the top of your app. */
export function BillstratoProvider(props: { client: BillstratoClient; children?: ReactNode }) {
  return createElement(Ctx.Provider, { value: props.client }, props.children);
}

export function useBillstrato(): BillstratoClient {
  const c = useContext(Ctx);
  if (!c) throw new Error("useBillstrato: wrap your app in <BillstratoProvider client={...}>");
  return c;
}

export interface CustomerState {
  customer: ClientCustomerInfo | null;
  loading: boolean;
  error: unknown;
  refresh: () => Promise<void>;
}

/** The customer, kept up to date whenever the client sees a change. */
export function useCustomer(): CustomerState {
  const client = useBillstrato();
  const [customer, setCustomer] = useState<ClientCustomerInfo | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const refresh = async () => {
    try {
      setCustomer(await client.getCustomer({ forceRefresh: true }));
      setError(null);
    } catch (e) {
      setError(e);
    }
  };
  useEffect(() => {
    let live = true;
    const off = client.onCustomerChange((c) => live && setCustomer(c));
    client
      .getCustomer()
      .then((c) => live && setCustomer(c))
      .catch((e) => live && setError(e))
      .finally(() => live && setLoading(false));
    const stop = client.refreshOnFocus();
    return () => {
      live = false;
      off();
      stop();
    };
  }, [client]);
  return { customer, loading, error, refresh };
}

/** `const { active, loading } = useEntitlement("pro")` */
export function useEntitlement(identifier: string): { active: boolean; entitlement: Entitlement | null; loading: boolean; error: unknown } {
  const { customer, loading, error } = useCustomer();
  const e = customer?.entitlements[identifier];
  return { active: e?.active === true, entitlement: e?.active ? e : null, loading, error };
}

/** Credit balance of one credit entitlement. */
export function useCredits(identifier: string): { balance: number; loading: boolean } {
  const { customer, loading } = useCustomer();
  return { balance: customer?.credits[identifier] ?? 0, loading };
}

/**
 * Shows `children` only with the entitlement, otherwise `fallback` (your paywall).
 *
 * ```tsx
 * <Entitlement id="pro" fallback={<Paywall />}><ProFeature /></Entitlement>
 * ```
 */
export function Entitlement(props: { id: string; children?: ReactNode; fallback?: ReactNode; loading?: ReactNode }) {
  const { active, loading } = useEntitlement(props.id);
  return createElement(Fragment, null, loading ? (props.loading ?? null) : active ? props.children : (props.fallback ?? null));
}
