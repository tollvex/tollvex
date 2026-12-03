"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

type Net = { network: string; label: string; asset: string };
type Info = { enabled: boolean; networks: Net[]; topupMinMicros: number; topupMaxMicros: number };
type Accept = { network: string; amount: string; asset: string; payTo: string; maxTimeoutSeconds: number; extra: { name: string; version: string } };
type Eth = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> };

const eth = () => (globalThis as unknown as { ethereum?: Eth }).ethereum;
const hex = (n: number) => `0x${n.toString(16)}`;
const randomNonce = () => `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("")}`;

/** Top up the prepaid balance with USDC through x402, signed by a browser wallet (EIP-3009, no gas for the payer). */
export function TopUp() {
  const router = useRouter();
  const [info, setInfo] = useState<Info | null>(null);
  const [amount, setAmount] = useState("5");
  const [network, setNetwork] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; link?: string } | null>(null);

  useEffect(() => {
    fetch("/api/v1/topup")
      .then((r) => r.json())
      .then((i: Info) => {
        setInfo(i);
        setNetwork(i.networks[0]?.network ?? "");
      })
      .catch(() => setInfo(null));
  }, []);

  if (!info?.enabled || info.networks.length === 0) {
    return <p className="text-sm text-dim">Crypto top-ups are not enabled yet.</p>;
  }

  async function run() {
    setMsg(null);
    const wallet = eth();
    if (!wallet) return setMsg({ ok: false, text: "No browser wallet found. Install MetaMask, Rabby or Coinbase Wallet." });
    setBusy(true);
    try {
      const url = `/api/v1/topup?amount=${encodeURIComponent(amount)}`;
      const headers = { "content-type": "application/json", "x-tollvex-client": "web" };
      const first = await fetch(url, { method: "POST", headers, body: "{}" });
      const req = await first.json();
      if (first.status !== 402) throw new Error(req.error?.message ?? `unexpected HTTP ${first.status}`);
      const accepted: Accept | undefined = req.accepts?.find((a: Accept) => a.network === network);
      if (!accepted) throw new Error("This network is not available for top-ups right now.");

      const chainId = Number(accepted.network.split(":")[1]);
      const [from] = (await wallet.request({ method: "eth_requestAccounts" })) as string[];
      try {
        await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex(chainId) }] });
      } catch {
        throw new Error(`Switch your wallet to ${info!.networks.find((n) => n.network === network)?.label} and try again.`);
      }

      const now = Math.floor(Date.now() / 1000);
      const authorization = {
        from,
        to: accepted.payTo,
        value: accepted.amount,
        validAfter: String(now - 60),
        validBefore: String(now + accepted.maxTimeoutSeconds),
        nonce: randomNonce(),
      };
      const typedData = {
        types: {
          EIP712Domain: [
            { name: "name", type: "string" },
            { name: "version", type: "string" },
            { name: "chainId", type: "uint256" },
            { name: "verifyingContract", type: "address" },
          ],
          TransferWithAuthorization: [
            { name: "from", type: "address" },
            { name: "to", type: "address" },
            { name: "value", type: "uint256" },
            { name: "validAfter", type: "uint256" },
            { name: "validBefore", type: "uint256" },
            { name: "nonce", type: "bytes32" },
          ],
        },
        primaryType: "TransferWithAuthorization",
        domain: { name: accepted.extra.name, version: accepted.extra.version, chainId, verifyingContract: accepted.asset },
        message: authorization,
      };
      const signature = (await wallet.request({ method: "eth_signTypedData_v4", params: [from, JSON.stringify(typedData)] })) as string;
      const payment = btoa(JSON.stringify({ x402Version: 2, accepted, payload: { signature, authorization } }));

      const paid = await fetch(url, { method: "POST", headers: { ...headers, "payment-signature": payment }, body: "{}" });
      const out = await paid.json();
      if (paid.status !== 200) throw new Error(out.error?.message ?? out.error ?? `payment failed (HTTP ${paid.status})`);
      setMsg({ ok: true, text: `Added $${(out.credited_usd_micros / 1e6).toFixed(2)}. New balance $${(out.balance_usd_micros / 1e6).toFixed(2)}.`, link: out.payment?.explorer });
      router.refresh();
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      setMsg({ ok: false, text: /reject|denied/i.test(text) ? "Signature cancelled." : text });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1.5">
          <span className="block text-xs text-dim">Amount (USD)</span>
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            className="h-10 w-28 rounded-md border border-line bg-bg px-3 font-mono text-sm outline-none focus:border-toll"
          />
        </label>
        <label className="space-y-1.5">
          <span className="block text-xs text-dim">Pay with USDC on</span>
          <select
            value={network}
            onChange={(e) => setNetwork(e.target.value)}
            className="h-10 rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-toll"
          >
            {info.networks.map((n) => (
              <option key={n.network} value={n.network}>
                {n.label}
              </option>
            ))}
          </select>
        </label>
        <button
          onClick={run}
          disabled={busy}
          className="h-10 rounded-md bg-toll px-4 text-sm font-medium text-ink hover:bg-[#ffc24d] disabled:opacity-50 cursor-pointer"
        >
          {busy ? "Waiting for wallet…" : "Top up with wallet"}
        </button>
      </div>
      <p className="text-xs text-dim">
        You sign a USDC transfer authorization (x402, EIP-3009). No gas needed; funds go straight to Tollvex. Limits $
        {info.topupMinMicros / 1e6}–${info.topupMaxMicros / 1e6}.
      </p>
      {msg && (
        <p className={`text-sm ${msg.ok ? "text-ok" : "text-bad"}`}>
          {msg.text}{" "}
          {msg.link && (
            <a href={msg.link} target="_blank" rel="noreferrer" className="underline">
              View transaction
            </a>
          )}
        </p>
      )}
    </div>
  );
}
