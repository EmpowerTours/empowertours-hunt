import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const WALLET = "0xABCDEF0000000000000000000000000000001234";
const session = vi.hoisted(() => ({ signedIn: true }));

vi.mock("@/lib/auth", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return {
    ...actual,
    requirePlayer: vi.fn(async () => {
      if (!session.signedIn) throw new actual.AuthError("no session");
      return {
        id: "player-1",
        walletAddress: "0xABCDEF0000000000000000000000000000001234",
        active: true,
        suspendedAt: null,
      };
    }),
  };
});

import { GET } from "@/app/api/cota/hyperliquid/fills/route";

const FILLS = [
  {
    coin: "BTC",
    px: "90000.0",
    sz: "0.001",
    side: "B",
    time: 1_790_000_000_000,
    dir: "Open Long",
    closedPnl: "0.0",
    hash: "0x" + "a1".repeat(32),
    fee: "0.0405",
    tid: 11,
    feeToken: "USDC",
  },
  {
    coin: "BTC",
    px: "90500.0",
    sz: "0.001",
    side: "A",
    time: 1_790_000_600_000,
    dir: "Close Long",
    closedPnl: "0.5",
    hash: "0x" + "b2".repeat(32),
    fee: "0.040725",
    tid: 12,
    feeToken: "USDC",
  },
];

const fetchMock = vi.fn();

beforeEach(() => {
  session.signedIn = true;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const req = (qs = "") =>
  new Request("http://localhost/api/cota/hyperliquid/fills" + qs);

describe("GET /api/cota/hyperliquid/fills", () => {
  it("asks Hyperliquid for the session wallet's fills and returns totals", async () => {
    fetchMock.mockResolvedValue(Response.json(FILLS));
    // A wallet in the query is ignored: only the session's own is read.
    const res = await GET(req("?wallet=0x" + "9".repeat(40)));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.wallet).toBe(WALLET.toLowerCase());
    expect(body.accountUrl).toBe(
      "https://app.hyperliquid.xyz/explorer/address/" + WALLET.toLowerCase(),
    );
    expect(body.fills.map((f: { dir: string }) => f.dir)).toEqual([
      "Close Long",
      "Open Long",
    ]);
    expect(body.summary.fillCount).toBe(2);
    expect(body.summary.netUsd).toBeCloseTo(0.418775, 9);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.hyperliquid.xyz/info");
    expect(JSON.parse(init.body)).toEqual({
      type: "userFills",
      user: WALLET.toLowerCase(),
      aggregateByTime: true,
    });
  });

  it("returns an empty history when the wallet has no fills", async () => {
    fetchMock.mockResolvedValue(Response.json([]));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect((await res.json()).summary.fillCount).toBe(0);
  });

  it("answers 401 when signed out, without calling Hyperliquid", async () => {
    session.signedIn = false;
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 502 unavailable when Hyperliquid errors", async () => {
    fetchMock.mockResolvedValue(new Response("down", { status: 503 }));
    const res = await GET(req());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "unavailable" });
  });

  it("answers 502 unavailable when the request fails or times out", async () => {
    fetchMock.mockRejectedValue(new DOMException("timeout", "TimeoutError"));
    const res = await GET(req());
    expect(res.status).toBe(502);
  });

  it("answers 502 unavailable when the body is not a fill list", async () => {
    fetchMock.mockResolvedValue(Response.json({ error: "bad" }));
    const res = await GET(req());
    expect(res.status).toBe(502);
  });
});
