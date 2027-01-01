// 서버 전용: 네이버 뉴스, 클리앙 모두의공원, 뽐뿌 뽐뿌게시판, 조선일보를 모아 실시간 인기 피드를 만든다.

export type SourceId = "naver" | "clien" | "ppomppu" | "chosun";

export interface FeedItem {
  id: string;
  source: SourceId;
  title: string;
  url: string;
  thumb: string | null;
  views: number | null;
  comments: number | null;
  likes: number | null;
  press?: string;
  publishedAt: string | null; // ISO
  timeText?: string | null;
  tag?: string | null;
  score: number; // 0..1 소스 내 정규화 점수
}

export interface SourceStatus {
  id: SourceId;
  name: string;
  ok: boolean;
  count: number;
  note?: string;
  error?: string;
}

export interface Feed {
  updatedAt: string;
  mixed: FeedItem[];
  sources: Record<SourceId, FeedItem[]>;
  status: SourceStatus[];
  fetchErrors?: string[];
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const SOURCE_NAMES: Record<SourceId, string> = {
  naver: "네이버 뉴스",
  clien: "클리앙 모두의공원",
  ppomppu: "뽐뿌 뽐뿌게시판",
  chosun: "조선일보",
};

const fetchErrors: string[] = [];
const tries_global: string[] = [];
function noteErr(url: string, e: unknown) {
  const err = e as Error & { cause?: Error & { code?: string } };
  fetchErrors.push(new URL(url).hostname + ": " + (err?.name ?? "") + " " + (err?.message ?? String(e)) + (err?.cause ? " / " + (err.cause.code ?? "") + " " + err.cause.message : ""));
  if (fetchErrors.length > 30) fetchErrors.shift();
}

async function fetchBuf(url: string, timeoutMs = 8000, mode = 0): Promise<Buffer> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...(mode === 1 ? ({ cache: "no-store" } as RequestInit) : {}),
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "User-Agent": mode === 2 ? "curl/8.5.0" : UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8",
      },
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return Buffer.from(await res.arrayBuffer());
  } catch (e) {
    noteErr(url, e);
    throw e;
  } finally {
    clearTimeout(t);
  }
}

async function fetchText(url: string, timeoutMs = 8000, charset?: string, mode = 0): Promise<string> {
  if (mode === 3 || mode === 4) {
    const https = await import("node:https");
    return await new Promise<string>((resolve, reject) => {
      const req = https.get(url, { headers: { "User-Agent": UA, Accept: "*/*", "Accept-Language": "ko-KR,ko;q=0.9", "Accept-Encoding": mode === 3 ? "gzip" : "identity" } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", async () => {
          let buf = Buffer.concat(chunks);
          const enc = String(res.headers["content-encoding"] ?? "");
          try {
            if (enc.includes("gzip")) buf = (await import("node:zlib")).gunzipSync(buf);
          } catch {}
          tries_global.push("node" + mode + " status=" + res.statusCode + " enc=" + enc + " raw=" + Buffer.concat(chunks).length + " len=" + buf.length);
          resolve(buf.toString("utf-8"));
        });
      });
      req.on("error", reject);
      req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
    });
  }
  const buf = await fetchBuf(url, timeoutMs, mode);
  if (url.includes("ppomppu")) tries_global.push("fetch" + mode + " len=" + buf.length);
  if (charset) return new TextDecoder(charset).decode(buf);
  const head = buf.subarray(0, 2048).toString("latin1");
  const m = /charset=["']?\s*([\w-]+)/i.exec(head);
  const cs = (m ? m[1] : "utf-8").toLowerCase();
  try {
    return new TextDecoder(cs === "euc-kr" || cs === "ks_c_5601-1987" || cs === "cp949" ? "euc-kr" : cs).decode(buf);
  } catch {
    return buf.toString("utf-8");
  }
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    const k = e.toLowerCase();
    if (ENT[k] !== undefined) return ENT[k];
    try {
      if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
      if (k.startsWith("#")) return String.fromCodePoint(parseInt(k.slice(1), 10));
    } catch {
      return all;
    }
    return all;
  });
}
const strip = (s: string) => decodeEntities(s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function parseCount(s: string | undefined | null): number | null {
  if (!s) return null;
  const t = s.replace(/,/g, "").trim();
  const m = /^([\d.]+)\s*([kKmM])?/.exec(t);
  if (!m) return null;
  let n = parseFloat(m[1]);
  if (isNaN(n)) return null;
  if (m[2]) n *= m[2].toLowerCase() === "k" ? 1000 : 1_000_000;
  return Math.round(n);
}

// "2027-01-01 17:44:32" (KST) -> ISO
function kstToIso(s: string): string | null {
  const m = /(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (!m) return null;
  const d = new Date(m[1] + "-" + m[2] + "-" + m[3] + "T" + m[4] + ":" + m[5] + ":" + (m[6] ?? "00") + "+09:00");
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function relToIso(label: string, now: number): string | null {
  const m = /(\d+)\s*(분|시간|일)전/.exec(label);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  const ms = m[2] === "분" ? 60e3 : m[2] === "시간" ? 3600e3 : 86400e3;
  return new Date(now - n * ms).toISOString();
}

const hoursAgo = (iso: string | null, now: number) => (iso ? Math.max(0, (now - new Date(iso).getTime()) / 3600e3) : 24);

async function mapLimit<T, R>(arr: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(arr.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, arr.length) }, async () => {
      while (i < arr.length) {
        const idx = i++;
        out[idx] = await fn(arr[idx]);
      }
    }),
  );
  return out;
}

/* ---------------- 네이버 뉴스 랭킹 (많이 본 뉴스) ---------------- */

export interface NaverEntry {
  press: string;
  rank: number;
  title: string;
  url: string;
  thumb: string | null;
  timeText: string | null;
}

export async function fetchNaverRanking(): Promise<NaverEntry[]> {
  const html = await fetchText("https://news.naver.com/main/ranking/popularDay.naver", 9000, "euc-kr");
  const out: NaverEntry[] = [];
  const boxes = html.split('<div class="rankingnews_box">').slice(1);
  for (const b of boxes) {
    const press = strip(/<strong class="rankingnews_name">(.*?)<\/strong>/s.exec(b)?.[1] ?? "");
    const lis = b.split(/<li>/).slice(1);
    for (const li of lis) {
      const rank = parseInt(/list_ranking_num">\s*(\d+)/.exec(li)?.[1] ?? "0", 10);
      const a = /<a href="([^"]+)" class="list_title[^"]*"[^>]*>(.*?)<\/a>/s.exec(li);
      if (!a || !rank) continue;
      const imgBlock = /class="list_img[\s\S]*?<img[^>]*src="([^"]+)"/.exec(li);
      let thumb = imgBlock ? decodeEntities(imgBlock[1]) : null;
      if (thumb && /errorimage|noimage/.test(thumb)) thumb = null;
      if (thumb) thumb = thumb.replace(/type=nf\d+_\d+/, "type=nf200_200");
      const timeText = strip(/<span class="list_time[^"]*">(.*?)<\/span>/s.exec(li)?.[1] ?? "") || null;
      out.push({ press, rank, title: strip(a[2]), url: decodeEntities(a[1]), thumb, timeText });
    }
  }
  if (!out.length) throw new Error("네이버 랭킹 항목을 찾지 못함");
  return out;
}

/* ---------------- 클리앙 모두의공원 ---------------- */

export async function fetchClien(now: number): Promise<FeedItem[]> {
  const pages = await Promise.allSettled(
    [0, 1, 2].map(async (p) => {
      let last: unknown = null;
      for (let i = 0; i < 3; i++) {
        try {
          const html = await fetchText("https://www.clien.net/service/board/park?od=T31&po=" + p, 9000);
          if (html.includes('data-role="list-row"')) return html;
          last = new Error("목록 없음");
        } catch (e) {
          last = e;
        }
      }
      throw last;
    }),
  );
  const items: FeedItem[] = [];
  const seen = new Set<string>();
  for (const pg of pages) {
    if (pg.status !== "fulfilled") continue;
    const html = pg.value;
    const start = html.indexOf('<div class="list_content">');
    const body = start >= 0 ? html.slice(start) : html;
    const rows = body.split(/<div class="list_item /).slice(1);
    for (const r of rows) {
      const head = r.slice(0, 300);
      if (/notice|hongbo|blocked/.test(head.split(">")[0])) continue;
      const sn = /data-board-sn=(\d+)/.exec(head)?.[1];
      if (!sn || seen.has(sn)) continue;
      const title = strip(/data-role="list-title-text"[^>]*>([\s\S]*?)<\/span>/.exec(r)?.[1] ?? "");
      if (!title) continue;
      seen.add(sn);
      const comments = parseInt(/data-comment-count=(\d+)/.exec(head)?.[1] ?? "0", 10);
      const likes = parseCount(strip(/data-role="list-like-count"><span>(.*?)<\/span>/.exec(r)?.[1] ?? "0")) ?? 0;
      const views = parseCount(strip(/<span class="hit">(.*?)<\/span>/.exec(r)?.[1] ?? ""));
      const ts = /class="timestamp">([^<]+)</.exec(r)?.[1] ?? "";
      items.push({
        id: "clien-" + sn,
        source: "clien",
        title,
        url: "https://www.clien.net/service/board/park/" + sn,
        thumb: null,
        views,
        comments,
        likes,
        publishedAt: kstToIso(ts),
        score: 0,
      });
    }
  }
  if (!items.length) throw new Error("클리앙 목록을 불러오지 못함");
  const recent = items.filter((x) => hoursAgo(x.publishedAt, now) <= 12);
  return recent.length >= 15 ? recent : items;
}

/* ---------------- 뽐뿌 뽐뿌게시판 ---------------- */

export async function fetchPpomppu(): Promise<{ items: FeedItem[]; note: string }> {
  // 게시판 HTML은 해외/클라우드 IP에서 403이 나서, 조회·추천·댓글 수가 들어 있는 공식 RSS를 사용
  const UA2 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  let xml = "";
  let lastErr = "";
  for (let attempt = 0; attempt < 3 && !xml.includes("<item>"); attempt++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 9000);
      const res = await fetch("https://www.ppomppu.co.kr/rss.php?id=freeboard", {
        signal: ctrl.signal,
        cache: "no-store",
        redirect: "follow",
        headers: { "User-Agent": UA2, Accept: "*/*" },
      });
      clearTimeout(t);
      if (!res.ok) {
        lastErr = "HTTP " + res.status;
        continue;
      }
      xml = Buffer.from(await res.arrayBuffer()).toString("utf-8");
      if (!xml.includes("<item>")) lastErr = "empty " + xml.length;
    } catch (e) {
      lastErr = String((e as Error)?.message ?? e);
    }
  }
  const items: FeedItem[] = [];
  for (const raw of xml.split("<item>").slice(1)) {
    const it = raw.split("</item>")[0];
    const title = strip(/<title>([\s\S]*?)<\/title>/.exec(it)?.[1] ?? "");
    const link = decodeEntities((/<link>([\s\S]*?)<\/link>/.exec(it)?.[1] ?? "").trim());
    const no = /no=(\d+)/.exec(link)?.[1];
    if (!title || !no) continue;
    const pub = /<pubDate>(.*?)<\/pubDate>/.exec(it)?.[1];
    const hits = /<hits>\s*\[(\d+)\|(\d+)\|(\d+)\|(\d+)\]/.exec(it);
    const d = pub ? new Date(pub) : null;
    items.push({
      id: "ppomppu-" + no,
      source: "ppomppu",
      title,
      url: "https://www.ppomppu.co.kr/zboard/view.php?id=freeboard&no=" + no,
      thumb: null,
      likes: hits ? parseInt(hits[1], 10) : null,
      views: hits ? parseInt(hits[2], 10) : null,
      comments: hits ? parseInt(hits[3], 10) : null,
      publishedAt: d && !isNaN(d.getTime()) ? d.toISOString() : null,
      score: 0,
    });
  }
  if (!items.length) throw new Error("뽐뿌 목록을 불러오지 못함" + (lastErr ? " (" + lastErr + ")" : ""));
  return { items, note: "공식 RSS · 최신 글의 조회/추천/댓글" };
}

/* ---------------- 조선일보 ---------------- */

interface ChosunHead {
  url: string;
  title: string;
  thumb: string | null;
}

export async function fetchChosunMain(): Promise<ChosunHead[]> {
  const html = await fetchText("https://www.chosun.com/", 12000);
  const re = /<a class="story-card__headline[^"]*" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const out: ChosunHead[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    let url = decodeEntities(m[1]);
    if (url.startsWith("/")) url = "https://www.chosun.com" + url;
    if (!/^https:\/\/www\.chosun\.com\//.test(url)) continue;
    if (/\/opinion\//.test(url) || /\/special\//.test(url) || /startup_story/.test(url)) continue;
    const key = url.replace(/\?.*$/, "");
    if (seen.has(key)) continue;
    const title = strip(m[2]);
    if (!title || /^사설/.test(title)) continue;
    seen.add(key);
    const next = html.indexOf('class="story-card__headline', re.lastIndex);
    const seg = html.slice(re.lastIndex, next > 0 ? next : re.lastIndex + 6000);
    const img = /<img[^>]*?src="([^"]+)"/.exec(seg)?.[1];
    out.push({ url: key, title, thumb: img ? decodeEntities(img) : null });
  }
  if (!out.length) throw new Error("조선일보 메인 헤드라인을 찾지 못함");
  return out;
}

async function naverArticleInfo(url: string): Promise<{ original: string | null; thumb: string | null; publishedAt: string | null }> {
  const html = await fetchText(url, 7000);
  const orig = /href="([^"]+)"[^>]*class="media_end_head_origin_link"/.exec(html)?.[1] ?? null;
  const thumb = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1] ?? null;
  const dt = /data-date-time="([^"]+)"/.exec(html)?.[1] ?? null;
  return {
    original: orig ? decodeEntities(orig).replace(/\?utm_.*$/, "") : null,
    thumb: thumb ? decodeEntities(thumb) : null,
    publishedAt: dt ? kstToIso(dt) : null,
  };
}

async function buildChosun(naver: NaverEntry[] | null, now: number): Promise<{ items: FeedItem[]; note: string }> {
  const [mainR, popR] = await Promise.allSettled([
    fetchChosunMain(),
    (async () => {
      const ranking = naver ?? (await fetchNaverRanking());
      const top = ranking.filter((e) => e.press === "조선일보").sort((a, b) => a.rank - b.rank).slice(0, 5);
      return mapLimit(top, 5, async (e) => {
        try {
          return { e, info: await naverArticleInfo(e.url) };
        } catch {
          return { e, info: { original: null, thumb: e.thumb, publishedAt: null } };
        }
      });
    })(),
  ]);
  const main = mainR.status === "fulfilled" ? mainR.value : [];
  const pop = popR.status === "fulfilled" ? popR.value : [];
  if (!main.length && !pop.length) throw new Error("조선일보를 불러오지 못함");

  const items: FeedItem[] = [];
  const used = new Set<string>();
  pop.forEach(({ e, info }, i) => {
    const url = info.original ?? e.url;
    used.add(url);
    const publishedAt = info.publishedAt ?? (e.timeText ? relToIso(e.timeText, now) : null);
    items.push({
      id: "chosun-pop-" + i,
      source: "chosun",
      title: e.title,
      url,
      thumb: info.thumb ?? e.thumb,
      views: null,
      comments: null,
      likes: null,
      press: "조선일보",
      publishedAt,
      timeText: e.timeText,
      tag: "많이 본 " + e.rank + "위",
      score: 1 - i * 0.07,
    });
  });
  const rest = main.filter((h) => !used.has(h.url));
  rest.forEach((h, i) => {
    const dm = /\/(\d{4})\/(\d{2})\/(\d{2})\//.exec(h.url);
    items.push({
      id: "chosun-main-" + i,
      source: "chosun",
      title: h.title,
      url: h.url,
      thumb: h.thumb,
      views: null,
      comments: null,
      likes: null,
      press: "조선일보",
      publishedAt: null,
      timeText: dm ? parseInt(dm[2], 10) + "." + parseInt(dm[3], 10) + "." : null,
      tag: i < 6 ? "메인" : null,
      score: 0.62 * (1 - i / Math.max(rest.length, 1)),
    });
  });
  return { items, note: pop.length ? "많이 본 조선일보 기사(네이버 랭킹) + 메인 헤드라인" : "메인 헤드라인" };
}

/* ---------------- 썸네일 (og:image) ---------------- */

const ogCache = new Map<string, { v: string | null; t: number }>();

async function ogImage(url: string): Promise<string | null> {
  const c = ogCache.get(url);
  if (c && Date.now() - c.t < 6 * 3600e3) return c.v;
  let v: string | null = null;
  try {
    const html = await fetchText(url, 5000);
    const m =
      /<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']+)["']/i.exec(html) ??
      /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image["']/i.exec(html);
    if (m) {
      v = decodeEntities(m[1]);
      if (v.startsWith("//")) v = "https:" + v;
      if (v.startsWith("/")) v = new URL(url).origin + v;
      if (!/^https?:\/\//.test(v) || /default|noimage|no_image|logo/i.test(v)) v = null;
    }
  } catch {
    v = null;
  }
  ogCache.set(url, { v, t: Date.now() });
  if (ogCache.size > 2000) ogCache.clear();
  return v;
}

/* ---------------- 점수 & 혼합 ---------------- */

function scoreCommunity(items: FeedItem[], now: number, windowH: number) {
  const pop = (x: FeedItem) => (x.views ?? 0) + 25 * (x.likes ?? 0) + 8 * (x.comments ?? 0);
  const lmax = Math.log1p(Math.max(...items.map(pop), 1));
  for (const x of items) {
    const p = Math.log1p(pop(x)) / lmax; // 조회수 중심 + 추천/댓글 가중
    const rec = Math.exp(-hoursAgo(x.publishedAt, now) / windowH);
    x.score = 0.72 * p + 0.28 * rec;
  }
  items.sort((a, b) => b.score - a.score);
}

function scoreNaver(entries: NaverEntry[], now: number): FeedItem[] {
  const items: FeedItem[] = entries.map((e, i) => {
    const publishedAt = e.timeText ? relToIso(e.timeText, now) : null;
    const rankScore = (6 - e.rank) / 5; // 1위=1.0 ... 5위=0.2
    const rec = Math.exp(-hoursAgo(publishedAt, now) / 10);
    return {
      id: "naver-" + i,
      source: "naver" as const,
      title: e.title,
      url: e.url,
      thumb: e.thumb,
      views: null,
      comments: null,
      likes: null,
      press: e.press,
      publishedAt,
      timeText: e.timeText,
      tag: e.press + " " + e.rank + "위",
      score: 0.7 * rankScore + 0.3 * rec,
    };
  });
  // 같은 사건이 여러 언론사 랭킹에 오르면 제목이 비슷한 기사끼리 묶어 가장 점수 높은 것만 남김
  const sorted = items.sort((a, b) => b.score - a.score);
  const kept: { item: FeedItem; grams: Set<string> }[] = [];
  for (const x of sorted) {
    const g = words(x.title);
    if (kept.some((k) => similar(k.grams, g))) continue;
    kept.push({ item: x, grams: g });
  }
  return kept.map((k) => k.item);
}

const HANJA: Record<string, string> = { "曺": "조", "李": "이", "文": "문", "尹": "윤", "韓": "한", "吳": "오", "朴": "박" };
function words(title: string): Set<string> {
  const t = title.replace(/\[[^\]]*\]/g, "").replace(/[曺李文尹韓吳朴]/g, (c) => HANJA[c] ?? c);
  const out = new Set<string>();
  for (const w of t.match(/[가-힣A-Za-z0-9]+/g) ?? []) {
    if (w.length < 2) continue;
    out.add(w.replace(/(에서|으로|에게|에는|이라|라고|까지|부터|들의|들은|들이|은|는|이|가|을|를|의|에|도|만|과|와|로)$/, "") || w);
  }
  return out;
}
function similar(a: Set<string>, b: Set<string>): boolean {
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter >= 3;
}

function mix(sources: Record<SourceId, FeedItem[]>): FeedItem[] {
  const order: SourceId[] = ["naver", "clien", "ppomppu", "chosun"];
  const pools = order.map((s) => ({ s, list: sources[s].slice(0, 25), i: 0 }));
  const out: FeedItem[] = [];
  const limit = Math.min(60, pools.reduce((a, p) => a + p.list.length, 0));
  while (out.length < limit) {
    // 각 소스의 다음 후보 중 점수가 가장 높은 것을 고르되, 최근 4개 중 같은 소스는 2개까지
    let best: (typeof pools)[number] | null = null;
    let fallback: (typeof pools)[number] | null = null;
    for (const p of pools) {
      if (p.i >= p.list.length) continue;
      if (!fallback || p.list[p.i].score > fallback.list[fallback.i].score) fallback = p;
      const recentSame = out.slice(-4).filter((x) => x.source === p.s).length;
      if (recentSame >= 2) continue;
      if (!best || p.list[p.i].score > best.list[best.i].score) best = p;
    }
    const pick = best ?? fallback;
    if (!pick) break;
    out.push(pick.list[pick.i++]);
  }
  return out;
}

/* ---------------- 캐시 ---------------- */

let cache: { feed: Feed; t: number } | null = null;
let inflight: Promise<Feed> | null = null;
const TTL = 5 * 60e3;

export async function getFeed(): Promise<Feed> {
  if (cache && Date.now() - cache.t < TTL) return cache.feed;
  if (inflight) return inflight;
  inflight = buildFeed()
    .then((f) => {
      cache = { feed: f, t: Date.now() };
      return f;
    })
    .catch((e) => {
      if (cache) return cache.feed;
      throw e;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

async function buildFeed(): Promise<Feed> {
  const now = Date.now();
  const [nv, cl, pp] = await Promise.allSettled([fetchNaverRanking(), fetchClien(now), fetchPpomppu()]);
  const naverEntries = nv.status === "fulfilled" ? nv.value : null;
  const ch = (await Promise.allSettled([buildChosun(naverEntries, now)]))[0];

  const status: SourceStatus[] = [];
  const sources: Record<SourceId, FeedItem[]> = { naver: [], clien: [], ppomppu: [], chosun: [] };
  const err = (r: PromiseSettledResult<unknown>) => (r.status === "rejected" ? String((r.reason as Error)?.message ?? r.reason) : undefined);

  if (nv.status === "fulfilled") sources.naver = scoreNaver(nv.value, now);
  status.push({ id: "naver", name: SOURCE_NAMES.naver, ok: nv.status === "fulfilled", count: sources.naver.length, note: "랭킹뉴스 · 많이 본 뉴스", error: err(nv) });

  if (cl.status === "fulfilled") {
    sources.clien = cl.value;
    scoreCommunity(sources.clien, now, 6);
  }
  status.push({ id: "clien", name: SOURCE_NAMES.clien, ok: cl.status === "fulfilled", count: sources.clien.length, note: "최근 12시간 글 · 조회/공감/댓글", error: err(cl) });

  if (pp.status === "fulfilled") {
    sources.ppomppu = pp.value.items;
    scoreCommunity(sources.ppomppu, now, 4);
  }
  status.push({ id: "ppomppu", name: SOURCE_NAMES.ppomppu, ok: pp.status === "fulfilled", count: sources.ppomppu.length, note: pp.status === "fulfilled" ? pp.value.note : undefined, error: err(pp) });

  if (ch.status === "fulfilled") sources.chosun = ch.value.items;
  status.push({ id: "chosun", name: SOURCE_NAMES.chosun, ok: ch.status === "fulfilled", count: sources.chosun.length, note: ch.status === "fulfilled" ? ch.value.note : undefined, error: err(ch) });

  // 소스별 점수를 0..1로 다시 정규화해 한 소스가 혼합 피드를 독점하지 않게 함
  for (const s of Object.keys(sources) as SourceId[]) {
    const list = sources[s];
    if (!list.length) continue;
    const hi = list[0].score;
    const lo = list[Math.min(list.length - 1, 24)].score;
    for (const x of list) x.score = hi > lo ? Math.max(0, Math.min(1, (x.score - lo) / (hi - lo))) : 1;
  }

  const mixed = mix(sources);

  // 썸네일: 커뮤니티 글은 og:image (상위 항목만, 시간 제한)
  const need = new Set<FeedItem>();
  for (const x of mixed.slice(0, 40)) if (!x.thumb) need.add(x);
  for (const s of ["clien", "ppomppu"] as SourceId[]) for (const x of sources[s].slice(0, 15)) if (!x.thumb) need.add(x);
  const deadline = Date.now() + 7000;
  await mapLimit([...need], 10, async (x) => {
    if (Date.now() > deadline) return;
    x.thumb = await ogImage(x.url);
  });

  return { updatedAt: new Date().toISOString(), mixed, sources, status };
}
