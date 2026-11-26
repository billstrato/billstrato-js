import { Billstrato } from "@billstrato/sdk";

export const billstrato = new Billstrato(process.env.BILLSTRATO_SECRET_KEY!, { appInfo: "nextjs-example/1.0" });

/** Your own authentication. */
export declare function currentUserId(): Promise<string>;
