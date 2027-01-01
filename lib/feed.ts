import { getCache } from "@vercel/functions";

// 서버 전용: 네이트 뉴스, 클리앙 모두의공원, 조선일보, 디시인사이드를 모아 실시간 인기 피드를 만든다.

export type SourceId = "nate" | "clien" | "chosun" | "dc";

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
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const SOURCE_NAMES: Record<SourceId, string> = {
  nate: "네이트 뉴스",
  clien: "클리앙 모두의공원",
  chosun: "조선일보",
  dc: "디시인사이드 실시간 베스트",
};

async function fetchText(url: string, timeoutMs = 8000, charset?: string, referer?: string): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  let buf: Buffer;
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8",
        ...(referer ? { Referer: referer } : {}),
      },
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    buf = Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(t);
  }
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

/* ---------------- 네이트 뉴스 랭킹 (조회순) ---------------- */

export interface NateEntry {
  press: string;
  rank: number;
  title: string;
  url: string;
  thumb: string | null;
  date: string | null;
}

async function fetchNatePage(url: string): Promise<NateEntry[]> {
  const html = await fetchText(url, 9000, "euc-kr");
  const out: NateEntry[] = [];
  const seen = new Set<string>();
  const chunks = html.split(/<dl class="mduRank\b/).slice(1);
  for (const raw of chunks) {
    const c = raw.slice(0, 3000);
    const rank = parseInt(/<dt>\s*<em>(\d+)<\/em>/.exec(c)?.[1] ?? "0", 10);
    const a = /<a\b[^>]*href="([^"]*news\.nate\.com\/view\/([0-9a-zA-Z]+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/.exec(c);
    if (!a || !rank || seen.has(a[2])) continue;
    const title = strip(/<h2\b[^>]*>([\s\S]*?)<\/h2>/.exec(c)?.[1] ?? "");
    if (!title) continue;
    seen.add(a[2]);
    const medium = /<span class="medium[^"]*">([\s\S]*?)<\/span>/.exec(c)?.[1] ?? "";
    const idDate = /^(\d{4})(\d{2})(\d{2})/.exec(a[2]);
    let thumb = /<img\b[^>]*\bsrc="([^"]+)"/.exec(a[3])?.[1] ?? null;
    if (thumb) {
      thumb = decodeEntities(thumb);
      if (thumb.startsWith("//")) thumb = "https:" + thumb;
      if (/no_?image|blank/i.test(thumb)) thumb = null;
    }
    out.push({
      press: strip(medium.split("<em")[0]),
      rank,
      title,
      url: "https://news.nate.com/view/" + a[2],
      thumb,
      date: idDate ? idDate[1] + "-" + idDate[2] + "-" + idDate[3] : null,
    });
  }
  if (!out.length) throw new Error("네이트 랭킹 항목을 찾지 못함");
  return out.sort((a, b) => a.rank - b.rank);
}

export async function fetchNateRanking(): Promise<NateEntry[]> {
  try {
    return await fetchNatePage("https://news.nate.com/rank/pop");
  } catch {
    return await fetchNatePage("https://news.nate.com/rank/");
  }
}

interface NateInfo {
  title: string | null;
  original: string | null;
  thumb: string | null;
  publishedAt: string | null;
}
const nateInfoCache = new Map<string, { v: NateInfo; t: number }>();

async function nateArticleInfo(url: string): Promise<NateInfo> {
  const c = nateInfoCache.get(url);
  if (c && Date.now() - c.t < 6 * 3600e3) return c.v;
  const html = await fetchText(url, 6000, "euc-kr");
  const title = /<meta property="og:title" content="([^"]+)"/.exec(html)?.[1];
  const thumb = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1];
  const dt = /<span class="firstDate">[\s\S]*?<em>([^<]+)<\/em>/.exec(html)?.[1];
  const orig = /https?:\/\/www\.chosun\.com\/[^"'\s<>]+\?utm_source=nate(?:&amp;|&)utm_medium=referral(?:&amp;|&)utm_campaign=nate-news/.exec(html)?.[0];
  let image = thumb ? decodeEntities(thumb) : null;
  if (image?.startsWith("//")) image = "https:" + image;
  if (image && (!/^https?:\/\//.test(image) || /no_?image|noimg/i.test(image))) image = null;
  const v: NateInfo = {
    title: title ? strip(title).replace(/\s*[:|]\s*네이트(?:\s*[가-힣]+)?\s*$/, "") : null,
    original: orig ? decodeEntities(orig).split("?")[0] : null,
    thumb: image,
    publishedAt: dt ? kstToIso(dt) : null,
  };
  nateInfoCache.set(url, { v, t: Date.now() });
  if (nateInfoCache.size > 1000) nateInfoCache.clear();
  return v;
}

async function enrichNate(x: FeedItem, chosun = false): Promise<void> {
  try {
    const info = await nateArticleInfo(x.url);
    if (info.title) x.title = info.title;
    if (info.publishedAt) x.publishedAt = info.publishedAt;
    if (!x.thumb) x.thumb = info.thumb;
    if (chosun && info.original) x.url = info.original;
  } catch {
    // 기사 상세를 못 가져와도 목록 정보는 유지
  }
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

// 혼합 피드에서만 같은 기사가 반복되지 않도록 네이트 원본 주소를 기억한다.
const nateAlias = new WeakMap<FeedItem, string>();

async function buildChosun(nateP: Promise<NateEntry[] | null>): Promise<{ items: FeedItem[]; note: string }> {
  const [mainR, extraR] = await Promise.allSettled([
    fetchChosunMain(),
    Promise.allSettled([
      fetchNatePage("https://news.nate.com/rank/cmt"),
      fetchNatePage("https://news.nate.com/rank/interest?sc=all&p=day"),
    ]),
  ]);
  const nate = await nateP;
  const main = mainR.status === "fulfilled" ? mainR.value : [];
  const extra = extraR.status === "fulfilled" ? extraR.value.flatMap((r) => r.status === "fulfilled" ? [r.value] : []) : [];
  const seen = new Set<string>();
  const popular: { e: NateEntry; label: string }[] = [];
  const labels = ["조회", "댓글", "관심"];
  [nate ?? [], ...extra].forEach((list, idx) => {
    for (const e of list) {
      if (e.press !== "조선일보" || seen.has(e.url) || popular.length >= 5) continue;
      seen.add(e.url);
      popular.push({ e, label: idx === 0 ? "조회 " + e.rank + "위" : idx <= labels.length - 1 ? labels[idx] + " 인기" : "인기" });
    }
  });
  if (!main.length && !popular.length) throw new Error("조선일보를 불러오지 못함");

  const items: FeedItem[] = popular.map(({ e, label }, i) => ({
    id: "chosun-pop-" + i,
    source: "chosun",
    title: e.title,
    url: e.url,
    thumb: e.thumb,
    views: null,
    comments: null,
    likes: null,
    press: "조선일보",
    publishedAt: null,
    timeText: e.date ? parseInt(e.date.slice(5, 7), 10) + "." + parseInt(e.date.slice(8, 10), 10) + "." : null,
    tag: label,
    score: 1 - i * 0.07,
  }));
  const deadline = Date.now() + 5000;
  await Promise.race([
    Promise.all(items.map((x) => enrichNate(x, true))),
    new Promise((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now()))),
  ]);
  items.forEach((x, i) => nateAlias.set(x, popular[i].e.url));
  const used = new Set(items.map((x) => x.url));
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
  return { items, note: popular.length ? "네이트 랭킹의 조선일보 기사 + 메인 헤드라인" : "메인 헤드라인" };
}

/* ---------------- 디시인사이드 실시간 베스트 ---------------- */

export function isDcImage(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      /^dccdn\d*\.dcinside\.co\.kr$/i.test(u.hostname) && u.pathname === "/viewimage.php";
  } catch {
    return false;
  }
}

export function parseDc(html: string): FeedItem[] {
  const clean = html.replace(/<template\b[\s\S]*?<\/template>/gi, "");
  const items: FeedItem[] = [];
  const seen = new Set<string>();
  for (const m of clean.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
    const attrs = m[1], row = m[2];
    const cls = /\bclass="([^"]*)"/.exec(attrs)?.[1] ?? "";
    if (!cls.split(/\s+/).includes("us-post")) continue;
    const no = /\bdata-no="(\d+)"/.exec(attrs)?.[1];
    if (!no || seen.has(no)) continue;
    const num = strip(/<td class="gall_num">([\s\S]*?)<\/td>/.exec(row)?.[1] ?? "");
    if (!/^\d+$/.test(num)) continue;
    if (/adult_tit/.test(row)) continue;
    const tit = /<td class="gall_tit[^"]*">([\s\S]*?)<\/td>/.exec(row)?.[1] ?? "";
    const a = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(tit);
    if (!a) continue;
    const inner = a[2];
    const title = strip(inner.replace(/<div class="thumimg">[\s\S]*?<\/div>/gi, ""));
    if (!title) continue;
    let image = /<div class="thumimg">\s*<img\b[^>]*?\bsrc="([^"]+)"/i.exec(inner)?.[1] ?? null;
    if (image) {
      image = decodeEntities(image);
      if (image.startsWith("//")) image = "https:" + image;
      if (image.startsWith("http://")) image = "https://" + image.slice(7);
    }
    const reply = /<span class="reply_num">\[?([\d,]+)/.exec(tit)?.[1];
    const date = /<td class="gall_date"[^>]*\btitle="([^"]+)"/.exec(row)?.[1];
    seen.add(no);
    items.push({
      id: "dc-" + no,
      source: "dc",
      title,
      url: "https://gall.dcinside.com/board/view/?id=dcbest&no=" + no,
      thumb: image && isDcImage(image) ? "/api/thumb?u=" + encodeURIComponent(image) : null,
      views: parseCount(strip(/<td class="gall_count">([\s\S]*?)<\/td>/.exec(row)?.[1] ?? "")),
      likes: parseCount(strip(/<td class="gall_recommend">([\s\S]*?)<\/td>/.exec(row)?.[1] ?? "")),
      comments: reply ? parseCount(reply) : 0,
      publishedAt: date ? kstToIso(date) : null,
      score: 0,
    });
  }
  return items;
}

const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

function dcTime(t: string, now = Date.now()): string | null {
  const absolute = kstToIso(t);
  if (absolute) return absolute;
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  const kst = new Date(now + 9 * 3600e3);
  if (m) {
    let v = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate(), +m[1], +m[2]) - 9 * 3600e3;
    if (v > now + 5 * 60e3) v -= 86400e3;
    return new Date(v).toISOString();
  }
  const rel = relToIso(t, now);
  if (rel) return rel;
  if (/방금/.test(t)) return new Date(now).toISOString();
  const d = /^(\d{2}|\d{1,2})[./](\d{1,2})$/.exec(t.trim());
  if (d) {
    let v = Date.UTC(kst.getUTCFullYear(), +d[1] - 1, +d[2]) - 9 * 3600e3;
    if (v > now + 86400e3) v = Date.UTC(kst.getUTCFullYear() - 1, +d[1] - 1, +d[2]) - 9 * 3600e3;
    return new Date(v).toISOString();
  }
  return null;
}

function dcThumb(image: string | undefined | null): string | null {
  if (!image) return null;
  let v = decodeEntities(image);
  if (v.startsWith("//")) v = "https:" + v;
  if (v.startsWith("http://")) v = "https://" + v.slice(7);
  return isDcImage(v) ? "/api/thumb?u=" + encodeURIComponent(v) : null;
}

function dcCount(text: string | undefined): number | null {
  if (text == null) return null;
  const t = text.replace(/조회|추천|댓글/g, "").replace(/[^\d.,천만]/g, "").trim();
  const m = /^([\d,.]+)\s*([천만])?$/.exec(t);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/,/g, ""));
  if (Number.isNaN(n)) return null;
  return Math.round(n * (m[2] === "만" ? 10000 : m[2] === "천" ? 1000 : 1));
}

// 디시인사이드 공식 홈페이지에 노출되는 실시간 베스트 목록
export function parseDcMain(html: string): FeedItem[] {
  const items: FeedItem[] = [];
  const seen = new Set<string>();
  const clean = html.replace(/<svg\b[\s\S]*?<\/svg>/gi, "");
  for (const m of clean.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = m[1], body = m[2];
    if (!/\bsection_code="realtime_best_p"/.test(attrs)) continue;
    if (/rtb-pin/.test(body)) continue; // 고정글 제외
    const href = decodeEntities(/\bhref="([^"]+)"/.exec(attrs)?.[1] ?? "");
    const no = /[?&]id=dcbest&no=(\d+)/.exec(href)?.[1];
    if (!no || seen.has(no)) continue;
    const titleHtml = /<span class="tit">([\s\S]*?)<em class="cmt">/.exec(body)?.[1]
      ?? /<span class="tit">([\s\S]*?)<\/span>\s*<span class="meta">/.exec(body)?.[1]
      ?? /<p class="th-tit">([\s\S]*?)<\/p>/.exec(body)?.[1] ?? "";
    const title = strip(titleHtml.replace(/<i\b[^>]*>[\s\S]*?<\/i>/g, ""));
    if (!title) continue;
    const gallery = strip(/<span class="m-gall">([\s\S]*?)<\/span>/.exec(body)?.[1] ?? "");
    const stats = [...body.matchAll(/<span class="m-stat">\s*<em class="sr">([\s\S]*?)<\/em>([\s\S]*?)<\/span>/g)];
    const stat = (name: string) => {
      const x = stats.find((z) => strip(z[1]) === name);
      return x ? dcCount(strip(x[2])) : null;
    };
    const cmt = /<em class="cmt">([\s\S]*?)<\/em>/.exec(body)?.[1];
    const time = strip(/<span class="m-time">([\s\S]*?)<\/span>/.exec(body)?.[1] ?? "");
    seen.add(no);
    items.push({
      id: "dc-" + no,
      source: "dc",
      title,
      url: "https://gall.dcinside.com/board/view/?id=dcbest&no=" + no,
      thumb: dcThumb(/<img\b[^>]*\bsrc="([^"]+)"/i.exec(body)?.[1]),
      views: stat("조회"),
      comments: cmt != null ? dcCount(strip(cmt)) : null,
      likes: stat("추천"),
      publishedAt: time ? dcTime(time) : null,
      tag: gallery || null,
      score: 0,
    });
  }
  return items;
}

export function parseDcMobile(html: string): FeedItem[] {
  const items: FeedItem[] = [];
  const seen = new Set<string>();
  const clean = html.replace(/<template\b[\s\S]*?<\/template>/gi, "");
  for (const part of clean.split(/<div class="gall-detail-lnktb">/).slice(1)) {
    const body = part.split(/<div class="gall-detail-lnktb">/)[0];
    const no = /\/board\/dcbest\/(\d+)/.exec(body)?.[1];
    if (!no || seen.has(no)) continue;
    const title = strip(/<span class="subjectin">([\s\S]*?)<\/span>/.exec(body)?.[1] ?? "");
    if (!title) continue;
    const info = /<ul class="ginfo[^"]*">([\s\S]*?)<\/ul>/.exec(body)?.[1] ?? "";
    const lis = [...info.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/g)].map((x) => ({ attrs: x[1], text: strip(x[2]) }));
    const time = lis.find((x) => /^(\d{1,2}:\d{2}|\d{1,2}[./]\d{1,2}|\d+\s*(분|시간|일)\s*전|방금)/.test(x.text))?.text ?? "";
    const views = lis.find((x) => x.text.startsWith("조회"))?.text;
    const likes = lis.find((x) => x.text.startsWith("추천") || /up-add/.test(x.attrs))?.text;
    const comments = /<span class="ct[^"]*">([\s\S]*?)<\/span>/.exec(body)?.[1];
    const imgTag = /<div class="thum-img">\s*(<img\b[^>]*>)/i.exec(body)?.[1] ?? "";
    seen.add(no);
    items.push({
      id: "dc-" + no,
      source: "dc",
      title,
      url: "https://gall.dcinside.com/board/view/?id=dcbest&no=" + no,
      thumb: dcThumb(/\bdata-original="([^"]+)"/.exec(imgTag)?.[1] ?? /\bsrc="([^"]+)"/.exec(imgTag)?.[1]),
      views: dcCount(views),
      comments: comments != null ? dcCount(strip(comments)) : 0,
      likes: dcCount(likes),
      publishedAt: time ? dcTime(time) : null,
      score: 0,
    });
  }
  return items;
}

type DcSaved = { items: FeedItem[]; savedAt: number; via: string };
const DC_CACHE_KEY = "dcbest-last-success-v1";
const DC_CACHE_SECONDS = 6 * 60 * 60;
let lastDc: DcSaved | null = null;

async function fetchDcPage(url: string, referer: string, mobile = false): Promise<string> {
  if (!mobile) return fetchText(url, 5000, undefined, referer);
  const res = await fetch(url, {
    signal: AbortSignal.timeout(5000),
    redirect: "follow",
    headers: {
      "User-Agent": MOBILE_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8",
      Referer: referer,
    },
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return await res.text();
}

export async function fetchDcFresh(): Promise<{ items: FeedItem[]; via: string }> {
  // 공식 홈의 실시간 베스트가 Vercel에서 가장 안정적이어서 먼저 사용
  const attempts: { via: string; run: () => Promise<FeedItem[]> }[] = [
    { via: "main", run: async () => parseDcMain(await fetchDcPage("https://www.dcinside.com/", "https://www.dcinside.com/")) },
    { via: "mobile", run: async () => parseDcMobile(await fetchDcPage("https://m.dcinside.com/board/dcbest", "https://m.dcinside.com/", true)) },
    { via: "gallery", run: async () => parseDc(await fetchDcPage("https://gall.dcinside.com/board/lists/?id=dcbest", "https://gall.dcinside.com/")) },
  ];
  const errors: string[] = [];
  for (const a of attempts) {
    try {
      const items = await a.run();
      if (items.length) return { items, via: a.via };
      errors.push(a.via + ": 목록 없음");
    } catch (e) {
      errors.push(a.via + ": " + ((e as Error)?.message ?? String(e)));
    }
  }
  throw new Error(errors.join("; "));
}

async function readDcCache(): Promise<DcSaved | null> {
  let saved = lastDc;
  try {
    const v = (await getCache().get(DC_CACHE_KEY)) as DcSaved | null;
    if (v && Array.isArray(v.items) && v.items.length && (!saved || v.savedAt > saved.savedAt)) saved = v;
  } catch {
    // 로컬 환경 등에서 런타임 캐시를 쓸 수 없으면 메모리 캐시 사용
  }
  return saved && Date.now() - saved.savedAt < DC_CACHE_SECONDS * 1000 ? saved : null;
}

export async function getDcWithCache(simulateFailure = false): Promise<FeedItem[]> {
  try {
    if (simulateFailure) throw new Error("테스트용 실패");
    const fresh = await fetchDcFresh();
    const saved: DcSaved = { items: fresh.items.map((x) => ({ ...x })), savedAt: Date.now(), via: fresh.via };
    lastDc = saved;
    try {
      await getCache().set(DC_CACHE_KEY, saved, { ttl: DC_CACHE_SECONDS });
    } catch {
      // 메모리 캐시는 유지
    }
    return fresh.items;
  } catch (e) {
    const saved = await readDcCache();
    if (saved) return saved.items.map((x) => ({ ...x }));
    throw e;
  }
}

async function fetchDc(): Promise<FeedItem[]> {
  return getDcWithCache();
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
  // 클리앙 원본 이미지 주소는 차단될 수 있어 본문에서 쓰는 축소 이미지 주소를 사용
  if (v) {
    try {
      const u = new URL(v);
      if (u.hostname === "edgio.clien.net" && u.pathname.startsWith("/F01/") && !u.search) {
        v = u.origin + u.pathname + "?scale=width:740";
      }
    } catch {
      v = null;
    }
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

function scoreNate(entries: NateEntry[]): FeedItem[] {
  const items: FeedItem[] = entries.map((e) => ({
    id: "nate-" + e.url.split("/").pop(),
    source: "nate" as const,
    title: e.title,
    url: e.url,
    thumb: e.thumb,
    views: null,
    comments: null,
    likes: null,
    press: e.press,
    publishedAt: null,
    timeText: e.date ? parseInt(e.date.slice(5, 7), 10) + "." + parseInt(e.date.slice(8, 10), 10) + "." : null,
    tag: "조회 " + e.rank + "위",
    score: 1 - (e.rank - 1) / Math.max(entries.length, 1),
  }));
  const kept: { item: FeedItem; grams: Set<string> }[] = [];
  for (const x of items) {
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

const titleKey = (s: string) => s.toLowerCase().replace(/[^0-9a-z가-힣]/g, "");

function duplicateStory(x: FeedItem, y: FeedItem): boolean {
  if (x.url === y.url || nateAlias.get(x) === y.url || nateAlias.get(y) === x.url) return true;
  const news = (z: FeedItem) => z.source === "nate" || z.source === "chosun";
  if (!news(x) || !news(y)) return false;
  const a = titleKey(x.title), b = titleKey(y.title);
  if (!a || !b) return false;
  if (a === b) return true;
  const truncated = (z: FeedItem) => /(?:\.\.\.|…)$/.test(z.title.trim());
  if (truncated(x) && a.length >= 12 && b.startsWith(a)) return true;
  if (truncated(y) && b.length >= 12 && a.startsWith(b)) return true;
  return false;
}

function mix(sources: Record<SourceId, FeedItem[]>): FeedItem[] {
  const order: SourceId[] = ["nate", "clien", "chosun", "dc"];
  const pools = order.map((s) => ({ s, list: sources[s].slice(0, 25), i: 0 }));
  const out: FeedItem[] = [];
  const limit = 64;
  while (out.length < limit) {
    // 모든 소스를 골고루 섞음: 같은 소스가 연속으로 나오지 않게 하고,
    // 방금 시작된 묶음에서 아직 나오지 않은 소스를 점수순으로 선택
    // 이미 혼합 피드에 들어간 같은 기사는 건너뛰고 다음 기사를 사용 (소스별 탭은 그대로 유지)
    for (const p of pools) {
      while (p.i < p.list.length && out.some((x) => duplicateStory(x, p.list[p.i]))) p.i++;
    }
    let best: (typeof pools)[number] | null = null;
    let alt: (typeof pools)[number] | null = null;
    let fallback: (typeof pools)[number] | null = null;
    const active = pools.filter((p) => p.i < p.list.length);
    const windowSize = Math.max(1, Math.min(order.length, active.length));
    const group = out.slice(out.length - (out.length % windowSize));
    for (const p of active) {
      if (!fallback || p.list[p.i].score > fallback.list[fallback.i].score) fallback = p;
      if (out.length && out[out.length - 1].source === p.s) continue;
      if (!alt || p.list[p.i].score > alt.list[alt.i].score) alt = p;
      if (group.some((x) => x.source === p.s)) continue;
      if (!best || p.list[p.i].score > best.list[best.i].score) best = p;
    }
    const pick = best ?? alt ?? fallback;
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

async function fetchFrom<T>(p: Promise<{ ok: true; v: T } | { ok: false; e: unknown }>): Promise<T> {
  const r = await p;
  if (r.ok) return r.v;
  throw r.e;
}

async function buildFeed(): Promise<Feed> {
  const now = Date.now();
  const nateP = fetchNateRanking().then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e }));
  const chP = buildChosun(nateP.then((r) => r.ok ? r.v : null));
  const [nv, cl, ch, dc] = await Promise.allSettled([fetchFrom(nateP), fetchClien(now), chP, fetchDc()]);

  const status: SourceStatus[] = [];
  const sources: Record<SourceId, FeedItem[]> = { nate: [], clien: [], chosun: [], dc: [] };
  const err = (r: PromiseSettledResult<unknown>) => (r.status === "rejected" ? String((r.reason as Error)?.message ?? r.reason) : undefined);

  if (nv.status === "fulfilled") sources.nate = scoreNate(nv.value);
  status.push({ id: "nate", name: SOURCE_NAMES.nate, ok: nv.status === "fulfilled", count: sources.nate.length, note: "랭킹뉴스 · 조회순", error: err(nv) });

  if (cl.status === "fulfilled") {
    sources.clien = cl.value;
    scoreCommunity(sources.clien, now, 6);
  }
  status.push({ id: "clien", name: SOURCE_NAMES.clien, ok: cl.status === "fulfilled", count: sources.clien.length, note: "최근 12시간 글 · 조회/공감/댓글", error: err(cl) });

  if (ch.status === "fulfilled") sources.chosun = ch.value.items;
  status.push({ id: "chosun", name: SOURCE_NAMES.chosun, ok: ch.status === "fulfilled", count: sources.chosun.length, note: ch.status === "fulfilled" ? ch.value.note : undefined, error: err(ch) });

  if (dc.status === "fulfilled") {
    sources.dc = dc.value;
    scoreCommunity(sources.dc, now, 6);
  }
  status.push({ id: "dc", name: SOURCE_NAMES.dc, ok: dc.status === "fulfilled", count: sources.dc.length, note: "실시간 베스트 · 조회/추천/댓글", error: err(dc) });

  // 소스별 점수를 0..1로 다시 정규화해 한 소스가 혼합 피드를 독점하지 않게 함
  for (const s of Object.keys(sources) as SourceId[]) {
    const list = sources[s];
    if (!list.length) continue;
    const hi = list[0].score;
    const lo = list[Math.min(list.length - 1, 24)].score;
    for (const x of list) x.score = hi > lo ? Math.max(0, Math.min(1, (x.score - lo) / (hi - lo))) : 1;
  }

  let mixed = mix(sources);

  // 썸네일: 커뮤니티 글은 og:image (상위 항목만, 시간 제한)
  const need = new Set<FeedItem>();
  for (const x of mixed.slice(0, 64)) if (x.source !== "dc" && (!x.thumb || (x.source === "nate" && !x.publishedAt))) need.add(x);
  for (const x of sources.clien.slice(0, 20)) if (!x.thumb) need.add(x);
  for (const x of sources.nate.slice(0, 30)) if (!x.publishedAt) need.add(x);
  const deadline = Date.now() + 7000;
  await Promise.race([
    mapLimit([...need], 10, async (x) => {
      if (Date.now() > deadline) return;
      if (x.source === "nate") await enrichNate(x);
      else x.thumb = await ogImage(x.url);
    }),
    new Promise((resolve) => setTimeout(resolve, 7500)),
  ]);

  // 전체 제목을 가져온 뒤 중복 확인 및 혼합을 다시 적용
  mixed = mix(sources);

  return { updatedAt: new Date().toISOString(), mixed, sources, status };
}
