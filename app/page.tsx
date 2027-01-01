"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type SourceId = "naver" | "clien" | "ppomppu" | "chosun";
type Tab = "mixed" | SourceId;

interface FeedItem {
  id: string;
  source: SourceId;
  title: string;
  url: string;
  thumb: string | null;
  views: number | null;
  comments: number | null;
  likes: number | null;
  press?: string;
  publishedAt: string | null;
  timeText?: string | null;
  tag?: string | null;
  score: number;
}
interface SourceStatus {
  id: SourceId;
  name: string;
  ok: boolean;
  count: number;
  note?: string;
  error?: string;
}
interface Feed {
  updatedAt: string;
  mixed: FeedItem[];
  sources: Record<SourceId, FeedItem[]>;
  status: SourceStatus[];
}

const SOURCES: { id: SourceId; label: string; short: string; color: string }[] = [
  { id: "naver", label: "네이버 뉴스", short: "네이버", color: "#03c75a" },
  { id: "clien", label: "클리앙 모두의공원", short: "클리앙", color: "#2f6fed" },
  { id: "ppomppu", label: "뽐뿌 게시판", short: "뽐뿌", color: "#ff6b35" },
  { id: "chosun", label: "조선일보", short: "조선일보", color: "#c8102e" },
];
const SRC = Object.fromEntries(SOURCES.map((s) => [s.id, s])) as Record<SourceId, (typeof SOURCES)[number]>;

const REFRESH_MS = 5 * 60 * 1000;

function fmtNum(n: number) {
  if (n >= 10000) return (n / 10000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, "") + "만";
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "천";
  return String(n);
}

function timeAgo(iso: string | null, now: number) {
  if (!iso) return null;
  const diff = Math.max(0, now - new Date(iso).getTime());
  const m = Math.floor(diff / 60000);
  if (m < 1) return "방금";
  if (m < 60) return m + "분 전";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "시간 전";
  return Math.floor(h / 24) + "일 전";
}

function Thumb({ item }: { item: FeedItem }) {
  const [failed, setFailed] = useState(false);
  const s = SRC[item.source];
  if (!item.thumb || failed) {
    return (
      <div className="thumb placeholder" style={{ ["--c" as string]: s.color }} aria-hidden>
        <span>{s.short}</span>
      </div>
    );
  }
  return (
    <div className="thumb">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={item.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    </div>
  );
}

function Row({ item, rank, now, showSource }: { item: FeedItem; rank: number; now: number | null; showSource: boolean }) {
  const s = SRC[item.source];
  const t = (now ? timeAgo(item.publishedAt, now) : null) ?? item.timeText ?? null;
  const meta: string[] = [];
  if (item.views != null) meta.push("조회 " + fmtNum(item.views));
  if (item.likes != null && item.likes > 0) meta.push((item.source === "clien" ? "공감 " : "추천 ") + fmtNum(item.likes));
  if (item.comments != null && item.comments > 0) meta.push("댓글 " + fmtNum(item.comments));
  if (item.source === "naver" && item.tag) meta.push(item.tag);
  if (item.source === "chosun" && item.tag) meta.push(item.tag);
  return (
    <li className="row">
      <a href={item.url} target="_blank" rel="noopener noreferrer" className="rowlink">
        <span className={"rank" + (rank <= 3 ? " top" : "")}>{rank}</span>
        <span className="body">
          <span className="title">{item.title}</span>
          <span className="meta">
            {showSource && (
              <span className="badge" style={{ ["--c" as string]: s.color }}>
                {s.short}
              </span>
            )}
            {meta.map((m, i) => (
              <span key={i} className="metaitem">
                {m}
              </span>
            ))}
            {t && <span className="metaitem time">{t}</span>}
          </span>
        </span>
        <Thumb item={item} />
      </a>
    </li>
  );
}

export default function Home() {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [tab, setTab] = useState<Tab>("mixed");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [spinning, setSpinning] = useState(false);
  const lastLoad = useRef(0);

  const load = useCallback(async (manual = false) => {
    if (manual) setSpinning(true);
    try {
      const res = await fetch("/api/feed", { cache: manual ? "reload" : "default" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = (await res.json()) as Feed;
      setFeed(data);
      setError(null);
      lastLoad.current = Date.now();
    } catch (e) {
      setError("불러오지 못했어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      setLoading(false);
      setNow(Date.now());
      if (manual) setTimeout(() => setSpinning(false), 500);
    }
  }, []);

  useEffect(() => {
    setNow(Date.now());
    load();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, REFRESH_MS);
    const tick = setInterval(() => setNow(Date.now()), 30000);
    const onVis = () => {
      if (document.visibilityState === "visible" && Date.now() - lastLoad.current > REFRESH_MS) load();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(id);
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [load]);

  const items = useMemo(() => {
    if (!feed) return [];
    if (tab === "mixed") return feed.mixed;
    return feed.sources[tab].slice(0, 40);
  }, [feed, tab]);

  const failed = feed?.status.filter((s) => !s.ok) ?? [];
  const dateStr = now ? new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "long" }).format(now) : " ";
  const clock = now ? new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "numeric", minute: "2-digit" }).format(now) : "";
  const hour = now ? parseInt(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Seoul", hour: "numeric", hour12: false }).format(now), 10) : 12;
  const greet = !now ? " " : hour < 5 ? "편안한 밤이에요" : hour < 11 ? "좋은 아침이에요" : hour < 17 ? "좋은 오후예요" : hour < 21 ? "좋은 저녁이에요" : "편안한 밤이에요";

  const onSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const query = q.trim();
    if (!query) return;
    window.open("https://search.naver.com/search.naver?query=" + encodeURIComponent(query), "_blank", "noopener");
  };

  return (
    <main className="wrap">
      <header className="hero">
        <div className="heroTop">
          <div>
            <div className="date">{dateStr}</div>
            <h1 className="greet">
              {greet} <span className="clock">{clock}</span>
            </h1>
          </div>
          <button className={"iconbtn" + (spinning ? " spin" : "")} onClick={() => load(true)} aria-label="새로고침" title="새로고침">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
          </button>
        </div>
        <form className="search" onSubmit={onSearch} role="search">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="네이버 검색" aria-label="네이버 검색" enterKeyHint="search" />
          <kbd>Enter</kbd>
        </form>
        <nav className="shortcuts" aria-label="바로가기">
          <a href="https://news.naver.com/" target="_blank" rel="noopener noreferrer">네이버 뉴스</a>
          <a href="https://www.clien.net/service/board/park" target="_blank" rel="noopener noreferrer">클리앙 모두의공원</a>
          <a href="https://www.ppomppu.co.kr/zboard/zboard.php?id=freeboard" target="_blank" rel="noopener noreferrer">뽐뿌 게시판</a>
          <a href="https://www.chosun.com/" target="_blank" rel="noopener noreferrer">조선일보</a>
        </nav>
      </header>

      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "mixed"} className={tab === "mixed" ? "on" : ""} onClick={() => setTab("mixed")}>
          지금 인기
        </button>
        {SOURCES.map((s) => (
          <button key={s.id} role="tab" aria-selected={tab === s.id} className={tab === s.id ? "on" : ""} onClick={() => setTab(s.id)}>
            <span className="dot" style={{ background: s.color }} />
            {s.label}
          </button>
        ))}
      </div>

      {failed.length > 0 && (
        <div className="notice">
          {failed.map((f) => f.name).join(", ")} 소식을 지금은 불러오지 못했어요. 나머지 소식은 정상적으로 보여드려요.
        </div>
      )}
      {error && !feed && <div className="notice">{error}</div>}

      <section className="card" aria-live="polite">
        <div className="cardHead">
          <h2>{tab === "mixed" ? "지금 인기" : SRC[tab].label}</h2>
          <span className="sub">
            {tab === "mixed"
              ? "4곳을 골고루 섞어 실시간 인기순"
              : feed?.status.find((s) => s.id === tab)?.note ?? ""}
          </span>
        </div>
        {loading && !feed ? (
          <ul className="list">
            {Array.from({ length: 8 }).map((_, i) => (
              <li key={i} className="row skeleton">
                <span className="sk rank" />
                <span className="body">
                  <span className="sk line" />
                  <span className="sk line short" />
                </span>
                <span className="sk thumb" />
              </li>
            ))}
          </ul>
        ) : items.length === 0 ? (
          <div className="empty">표시할 소식이 없어요.</div>
        ) : (
          <ul className="list">
            {items.map((it, i) => (
              <Row key={it.id} item={it} rank={i + 1} now={now} showSource={tab === "mixed"} />
            ))}
          </ul>
        )}
      </section>

      <footer className="foot">
        {feed && (
          <span>
            {new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "numeric", minute: "2-digit" }).format(new Date(feed.updatedAt))} 업데이트 · 5분마다
            자동 새로고침
          </span>
        )}
        <span className="links">
          {feed?.status.map((s) => (
            <span key={s.id} className={s.ok ? "ok" : "bad"} title={s.error ?? s.note}>
              {SRC[s.id].short} {s.ok ? s.count : "오류"}
            </span>
          ))}
        </span>
      </footer>
    </main>
  );
}
