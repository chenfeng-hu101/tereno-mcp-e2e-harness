import { createPublicClient, http, keccak256, type Hex } from "viem";
import { base } from "viem/chains";

const EIP1967_IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc" as const;
const EIP1167_PREFIX = "0x363d3d373d3d3d363d73";

const RISK_SELECTORS: ReadonlyArray<readonly [string, string]> = [
  ["40c10f19", "MINT_SELECTOR_PRESENT"],
  ["44337ea1", "BLACKLIST_SELECTOR_PRESENT"],
  ["f9f92be4", "BLACKLIST_SELECTOR_PRESENT"],
  ["8456cb59", "PAUSE_SELECTOR_PRESENT"],
];

export interface ContractInvestigationPayload {
  bytecodeHash: Hex;
  computedAtBlock: number;
  verdict: "allow" | "review" | "block";
  reasonCodes: string[];
  findings: {
    isProxy: boolean;
    proxyImplementation: string | null;
    bytecodeBytes: number;
    exitChecked: boolean;
    holdersChecked: boolean;
  };
}

export async function inspectBaseContract(
  address: Hex,
  rpcUrl = process.env.BASE_RPC_URL || "https://mainnet.base.org",
): Promise<ContractInvestigationPayload> {
  const client = createPublicClient({ chain: base, transport: http(rpcUrl) });
  const [blockNumber, code, implWord] = await Promise.all([
    client.getBlockNumber(),
    client.getCode({ address }),
    client.getStorageAt({ address, slot: EIP1967_IMPL_SLOT }).catch(() => "0x" as Hex),
  ]);

  const bytecode: Hex = code && code !== "0x" ? code : "0x";
  const bytecodeBytes = bytecode === "0x" ? 0 : (bytecode.length - 2) / 2;
  const bytecodeHash = keccak256(bytecode);

  const implHex =
    typeof implWord === "string" && implWord.length === 66 ? `0x${implWord.slice(26)}` : null;
  const isEip1967Proxy = Boolean(implHex && implHex !== "0x0000000000000000000000000000000000000000");
  const isEip1167Clone = bytecode.toLowerCase().startsWith(EIP1167_PREFIX);
  const isProxy = isEip1967Proxy || isEip1167Clone;

  const reasonCodes: string[] = [];
  if (bytecodeBytes === 0) {
    reasonCodes.push("NO_DEPLOYED_BYTECODE");
  } else {
    reasonCodes.push("DEPLOYED_BYTECODE_VERIFIED");
    const lower = bytecode.toLowerCase();
    for (const [selector, codeName] of RISK_SELECTORS) {
      if (lower.includes(selector) && !reasonCodes.includes(codeName)) {
        reasonCodes.push(codeName);
      }
    }
    if (isEip1967Proxy) reasonCodes.push("EIP1967_PROXY_DETECTED");
    if (isEip1167Clone) reasonCodes.push("EIP1167_CLONE_DETECTED");
  }

  const verdict: "allow" | "review" | "block" =
    bytecodeBytes === 0 ? "block" : isProxy || reasonCodes.length > 1 ? "review" : "allow";

  return {
    bytecodeHash,
    computedAtBlock: Number(blockNumber),
    verdict,
    reasonCodes,
    findings: {
      isProxy,
      proxyImplementation: isEip1967Proxy ? implHex : null,
      bytecodeBytes,
      exitChecked: false,
      holdersChecked: false,
    },
  };
}
