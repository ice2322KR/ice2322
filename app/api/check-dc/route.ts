import { fetchDcFresh, getDcWithCache } from "@/lib/feed";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const headers = { "Cache-Control": "no-store" };
  try {
    if (q.get("fallback") === "1") {
      const items = await getDcWithCache(true);
      return Response.json({ ok: true, count: items.length, region: process.env.VERCEL_REGION }, { headers });
    }
    const r = await fetchDcFresh();
    return Response.json({ ok: true, via: r.via, count: r.items.length, thumbs: r.items.filter((x) => x.thumb).length, region: process.env.VERCEL_REGION }, { headers });
  } catch (e) {
    return Response.json({ ok: false, error: String(e) }, { headers });
  }
}
