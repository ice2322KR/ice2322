import { NextResponse } from "next/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const urls = [
    "https://www.ppomppu.co.kr/rss.php?id=freeboard",
    "http://www.ppomppu.co.kr/rss.php?id=freeboard",
    "https://www.ppomppu.co.kr/zboard/zboard.php?id=freeboard",
    "https://m.ppomppu.co.kr/new/bbs_list.php?id=freeboard",
    "https://www.ppomppu.co.kr/",
    "https://www.clien.net/service/board/park",
  ];
  const out: Record<string, unknown> = {};
  await Promise.all(urls.map(async (url) => {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" }, redirect: "manual", cache: "no-store" });
      const b = Buffer.from(await res.arrayBuffer());
      out[url] = { status: res.status, len: b.length, enc: res.headers.get("content-encoding"), loc: res.headers.get("location"), items: b.toString("utf-8").split("<item>").length - 1, rows: b.toString("utf-8").split('data-role="list-row"').length - 1 };
    } catch (e) {
      out[url] = { err: String(e) + " " + String((e as any)?.cause?.message ?? "") };
    }
  }));
  // node https raw
  try {
    const https = await import("node:https");
    out["nodehttps"] = await new Promise((resolve) => {
      https.get("https://www.ppomppu.co.kr/rss.php?id=freeboard", { headers: { "User-Agent": UA, "Accept-Encoding": "identity" } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, len: Buffer.concat(chunks).length, headers: res.headers }));
      }).on("error", (e) => resolve({ err: String(e) }));
    });
  } catch (e) {
    out["nodehttps"] = String(e);
  }
  return NextResponse.json(out);
}
