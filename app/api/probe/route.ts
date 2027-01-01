import { NextResponse } from "next/server";
import { fetchPpomppu } from "@/lib/feed";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  const out: Record<string, unknown> = {};
  const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const url = "https://www.ppomppu.co.kr/rss.php?id=freeboard";
  for (const [name, init] of [
    ["manual_star", { headers: { "User-Agent": UA, Accept: "*/*" }, redirect: "manual" }],
    ["follow_star", { headers: { "User-Agent": UA, Accept: "*/*" }, redirect: "follow" }],
    ["follow_nostore", { headers: { "User-Agent": UA, Accept: "*/*" }, redirect: "follow", cache: "no-store" }],
  ] as const) {
    try {
      const res = await fetch(url, init as RequestInit);
      const b = Buffer.from(await res.arrayBuffer());
      out[name] = { status: res.status, len: b.length, loc: res.headers.get("location") };
    } catch (e) {
      out[name] = { err: String(e) };
    }
  }
  try {
    const r = await fetchPpomppu();
    out.fn = { count: r.items.length };
  } catch (e) {
    out.fn = { err: String((e as Error).message) };
  }
  return NextResponse.json(out);
}
