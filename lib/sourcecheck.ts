export const runtimeInfo = () => process.env.VERCEL_REGION ?? "local";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MUA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

const sites: Record<string, { url: string; marker: string; mobile?: boolean }> = {
  dc: { url: "https://gall.dcinside.com/board/lists/?id=dcbest", marker: 'data-type="icon_btimebest"' },
  dcm: { url: "https://m.dcinside.com/board/dcbest", marker: 'class="gall-detail-lnktb"', mobile: true },
  dcmain: { url: "https://www.dcinside.com/", marker: 'id=dcbest&no=' },
  dcmmain: { url: "https://m.dcinside.com/", marker: "/board/dcbest/", mobile: true },
  dcmmain2: { url: "https://m.dcinside.com/", marker: "dcbest", mobile: true },
  pann: { url: "https://pann.nate.com/talk/ranking", marker: 'class="rankNum"' },
  ruliweb: { url: "https://bbs.ruliweb.com/best/all", marker: 'class="subject_link' },
  bobaedream: { url: "https://www.bobaedream.co.kr/list?code=best", marker: 'class="bsubject"' },
  mlbpark: { url: "https://mlbpark.donga.com/mp/best.php?b=bullpen&m=like", marker: 'class="txt" href="https://mlbpark.donga.com/mp/b.php?b=bullpen' },
  ouh: { url: "https://www.todayhumor.co.kr/board/list.php?table=bestofbest", marker: 'td class="subject"' },
  instiz: { url: "https://www.instiz.net/pt", marker: 'class="r' },
  instizhot: { url: "https://www.instiz.net/hot.htm", marker: '조회' },
  ruliweb2: { url: "https://bbs.ruliweb.com/best/humor_only", marker: 'class="subject_link' },
  ruliweb3: { url: "https://m.ruliweb.com/best/all", marker: '/read/' },
  fmkorea: { url: "https://www.fmkorea.com/best", marker: 'class="hotdeal_var8"' },
  theqoo: { url: "https://theqoo.net/hot", marker: 'href="/hot/' },
};

export async function check(req: Request) {
  const q = new URL(req.url).searchParams;
  const key = q.get("s") ?? "";
  const headers = { "Cache-Control": "no-store" };
  const site = sites[key];
  if (!site) return Response.json({ error: "unknown" }, { status: 400, headers });
  const start = Date.now();
  try {
    const origin = new URL(site.url).origin + "/";
    const res = await fetch(site.url, {
      cache: "no-store",
      redirect: "follow",
      signal: AbortSignal.timeout(10000),
      headers: {
        "User-Agent": site.mobile ? MUA : UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8",
        Referer: origin,
      },
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const ct = res.headers.get("content-type") ?? "";
    const m = /charset\s*=\s*["']?([\w-]+)/i.exec(ct + " " + buf.subarray(0, 3000).toString("latin1"));
    let cs = (m?.[1] ?? "utf-8").toLowerCase();
    if (["ks_c_5601-1987", "cp949"].includes(cs)) cs = "euc-kr";
    let h: string;
    try { h = new TextDecoder(cs).decode(buf); } catch { h = buf.toString("utf8"); }
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(h)?.[1]?.trim() ?? "";
    const marker = h.split(site.marker).length - 1;
    const challenge = /Just a moment|cf-chl-|Attention Required/i.test(title) || res.headers.get("cf-mitigated") === "challenge";
    const out: Record<string, unknown> = {
      key, region: runtimeInfo(), status: res.status, bytes: buf.length, title, marker, challenge,
      ms: Date.now() - start, final: res.url, cf: res.headers.get("cf-mitigated"),
    };
    if (q.get("html") === "1") out.html = h;
    return Response.json(out, { headers });
  } catch (e) {
    return Response.json({ key, region: runtimeInfo(), error: String(e), ms: Date.now() - start }, { headers });
  }
}
