import { NextResponse } from "next/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const out: Record<string, unknown> = {};
  const jar: Record<string, string> = {};
  const grab = (res: Response) => {
    const sc = (res.headers as any).getSetCookie ? (res.headers as any).getSetCookie() : [res.headers.get("set-cookie")].filter(Boolean);
    for (const c of sc as string[]) {
      const kv = c.split(";")[0];
      const i = kv.indexOf("=");
      if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
    }
    return sc;
  };
  const cookieHeader = () => Object.entries(jar).map(([k, v]) => k + "=" + v).join("; ");
  let url = "https://www.ppomppu.co.kr/";
  for (let i = 0; i < 4; i++) {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*", ...(cookieHeader() ? { Cookie: cookieHeader() } : {}) }, redirect: "manual", cache: "no-store" });
    const b = Buffer.from(await res.arrayBuffer());
    out["home" + i] = { url, status: res.status, len: b.length, loc: res.headers.get("location"), setCookie: grab(res) };
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) url = new URL(loc, url).toString();
    else break;
  }
  for (const ck of [cookieHeader(), "ppck=1"]) {
    const res = await fetch("https://www.ppomppu.co.kr/rss.php?id=freeboard", { headers: { "User-Agent": UA, Accept: "*/*", Cookie: ck }, redirect: "manual", cache: "no-store" });
    const b = Buffer.from(await res.arrayBuffer());
    out["rss " + ck] = { status: res.status, len: b.length, items: b.toString("utf-8").split("<item>").length - 1 };
  }
  const res = await fetch("https://www.ppomppu.co.kr/zboard/zboard.php?id=freeboard", { headers: { "User-Agent": UA, Accept: "*/*", Cookie: cookieHeader() || "ppck=1" }, redirect: "manual", cache: "no-store" });
  const b = Buffer.from(await res.arrayBuffer());
  out["board with cookie"] = { status: res.status, len: b.length };
  return NextResponse.json(out);
}
