import { NextResponse } from "next/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  const out: Record<string, unknown> = {};
  const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  for (const [name, url] of [["pp", "https://www.ppomppu.co.kr/rss.php?id=freeboard"], ["clien", "https://www.clien.net/service/board/park"]] as const) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" }, redirect: "manual", cache: "no-store" });
      const b = Buffer.from(await res.arrayBuffer());
      out[name] = { status: res.status, len: b.length, headers: Object.fromEntries(res.headers.entries()), head: b.toString("utf-8").slice(0, 200) };
    } catch (e) {
      out[name] = { err: String(e) };
    }
  }
  return NextResponse.json(out);
}
