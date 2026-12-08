import crypto from "node:crypto";
import type { Hex, PrivateKeyAccount } from "viem";

export const TERENO_EIP712_DOMAIN = {
  name: "Tereno Agent API",
  version: "1",
  chainId: 8453,
  salt: "0x262c271b0d3c3d20c1aaa16174a0bd29f50e4d90bbe06804d086c23dc3ad9605" as Hex,
} as const;

export const TERENO_AGENT_ACTION_TYPES = {
  AgentAction: [
    { name: "action", type: "string" },
    { name: "resource", type: "string" },
    { name: "timestamp", type: "uint256" },
    { name: "nonce", type: "string" },
  ],
} as const;

export interface SignedAgentAction {
  wallet: Hex;
  signature: Hex;
  timestamp: number;
  nonce: string;
}

export async function signAgentAction(
  account: PrivateKeyAccount,
  action: string,
  resource: string,
  noncePrefix = "e2e",
): Promise<SignedAgentAction> {
  const timestamp = Date.now();
  const nonce = `${noncePrefix}_${crypto.randomBytes(8).toString("hex")}`;
  const signature = await account.signTypedData({
    domain: TERENO_EIP712_DOMAIN,
    types: TERENO_AGENT_ACTION_TYPES,
    primaryType: "AgentAction",
    message: {
      action,
      resource,
      timestamp: BigInt(timestamp),
      nonce,
    },
  });
  return {
    wallet: account.address,
    signature,
    timestamp,
    nonce,
  };
}

export async function signedCreditInvokeHeaders(
  account: PrivateKeyAccount,
  capabilityId: string,
): Promise<Record<string, string>> {
  const signed = await signAgentAction(account, "capability_credit_invoke", capabilityId, "credit");
  return {
    "x-agent-wallet": signed.wallet,
    "x-agent-signature": signed.signature,
    "x-agent-timestamp": String(signed.timestamp),
    "x-agent-nonce": signed.nonce,
  };
}
