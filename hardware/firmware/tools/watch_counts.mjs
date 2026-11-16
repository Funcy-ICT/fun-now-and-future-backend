// 簡易な受け口（mock_server.mjs）の台数を、10秒ごとに1行ずつ書き足して表示する。
// 1行に、最新の送信の台数と、受け口を起動してからの累積の台数（MAC の重複を除く）を出す。
//
// 使い方: node hardware/firmware/tools/watch_counts.mjs
//   環境変数 URL（既定 http://localhost:8080）、INTERVAL（秒。既定 10）
// ESP32 は1分ごとに送るので、最新の送信の台数は1分ごとに変わる。止めるときは Ctrl + C
const base = process.env.URL ?? "http://localhost:8080";
const intervalMs = (Number(process.env.INTERVAL) || 10) * 1000;

const padL = (v, n) => String(v).padStart(n);
const pad = (v, n) => String(v).padEnd(n);
const jstTime = (iso) => new Date(new Date(iso).getTime() + 9 * 3600 * 1000).toISOString().slice(11, 19);

console.log("時刻      location    | 最新の送信     全部 Apple  対象 | 累積  送信   全部 Apple  対象");
console.log("全部: 検出した端末 / Apple: Company ID が 004C / 対象: Apple の Nearby Info（サーバーが数えるもの）");
console.log("累積は、受け口を起動してからの MAC の重複を除いた数。MAC は時間で変わるので、同じ人も別の1台として足される");
console.log("-".repeat(96));

const tick = async () => {
  const now = jstTime(new Date().toISOString());
  try {
    const res = await fetch(`${base}/summary`);
    const rows = await res.json();
    if (rows.length === 0) {
      console.log(`${now}  まだ届いていない`);
      return;
    }
    for (const r of rows) {
      const l = r.latest;
      const c = r.cumulative;
      console.log(`${now}  ${pad(r.location, 11)} | ${jstTime(l.receivedAt)}受信 ${padL(l.total, 5)}${padL(l.apple, 6)}${padL(l.target, 6)} |`
        + ` ${padL(c.posts, 9)}${padL(c.total, 7)}${padL(c.apple, 6)}${padL(c.target, 6)}`);
    }
  } catch {
    console.log(`${now}  受け口に接続できない（${base}）。mock_server.mjs を起動しているか確かめる`);
  }
};

await tick();
setInterval(tick, intervalMs);
