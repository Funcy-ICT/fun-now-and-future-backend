"""台数の履歴と、待ち時間のラベルを読み込み、検証する。

台数は aggregate_runs、ラベルは wait_labels の形（cloud/bigquery/*.schema.json）で受け取る。
ファイルから読んでもBigQueryから読んでも、同じ関数で検証するので、後の処理は入力元を知らなくてよい。
"""

import json
import re
from pathlib import Path

import pandas as pd

WINDOW = pd.Timedelta(minutes=5)
# 集計は窓が閉じた60秒後に動く（ADR 0010）。それより前の時刻の予測に、その窓を使ってはいけない
AGGREGATE_DELAY = pd.Timedelta(minutes=1)

LABEL_COLUMNS = ["visitId", "location", "joinedAt", "waitMinutes", "source"]
SOURCES = {"app", "manual", "synthetic"}
MAX_WAIT_MINUTES = 120  # これを超える値は、単位の間違い（秒で入れたなど）とみなす

MAX_BYTES_BILLED = 5 * 1024**3  # cloud/src/lib/bigquery.ts と同じ上限


class DataError(ValueError):
    """入力データの誤り。どの行の何が悪いかをメッセージに書く。"""


def parse_time(value, where: str = "時刻") -> pd.Timestamp:
    """UTCのTimestampにする。日本時間とUTCを取り違えないよう、時差の無い時刻は受け付けない。"""
    try:
        ts = pd.Timestamp(value)
    except (ValueError, TypeError) as error:
        raise DataError(f"{where}: 時刻として読めない: {value!r}") from error
    if pd.isna(ts):
        raise DataError(f"{where}: 時刻が空")
    if ts.tzinfo is None:
        raise DataError(f"{where}: 時差が無い: {value!r}（例: 2026-12-21T12:15:00+09:00）")
    return ts.tz_convert("UTC")


def to_jst(times: pd.Series) -> pd.Series:
    return times.dt.tz_convert("Asia/Tokyo")


def jst_weekday(ts: pd.Timestamp) -> int:
    """日本時間の曜日。TypeScript側のjstWeekdayと同じく、日曜が0（pandasは月曜が0なのでずらす）。"""
    return (ts.tz_convert("Asia/Tokyo").weekday() + 1) % 7


def counts_from_runs(runs: list[dict], location: str) -> pd.DataFrame:
    """aggregate_runsの行から、1つのlocationの台数を取り出す。

    返す列: windowStart（UTC）, availableAt（その窓を予測に使えるようになる時刻）, count, configHash
    """
    rows = []
    for i, run in enumerate(runs, start=1):
        where = f"台数の{i}件目"
        try:
            start = parse_time(run["windowStart"], f"{where}のwindowStart")
            computed = parse_time(run["computedAt"], f"{where}のcomputedAt")
            found = [item for item in run["locations"] if item["location"] == location]
            if start != start.floor(WINDOW):
                raise DataError(f"{where}: windowStartが5分の区切りでない: {start}")
            for item in found:
                rows.append({
                    "windowStart": start,
                    "computedAt": computed,
                    "availableAt": max(start + WINDOW + AGGREGATE_DELAY, computed),
                    "count": _count(item["uniqueDeviceCount"], where),
                    "configHash": run["configHash"],
                })
                if int(item["weekday"]) != jst_weekday(start):
                    raise DataError(
                        f"{where}: weekdayが{item['weekday']}だが、windowStartは日本時間で{jst_weekday(start)}（日曜が0）"
                    )
        except (KeyError, TypeError) as error:
            raise DataError(f"{where}: aggregate_runsの形になっていない（{error!r}）") from error
    if not rows:
        raise DataError(f"location「{location}」の台数が1件も無い")

    counts = pd.DataFrame(rows).sort_values(["windowStart", "computedAt"])
    # 同じ窓が2回あれば、先に計算された方を使う。Pub/Subは同じ行を2回届けることがあり、
    # /aggregateを再実行した場合の2回目は、遅れて届いた分しか数えていないため
    counts = counts.drop_duplicates("windowStart", keep="first")
    return counts.drop(columns="computedAt").reset_index(drop=True)


def _count(value, where: str) -> int:
    # BigQueryから書き出したJSONでは、INT64が文字列になる
    if isinstance(value, bool) or not re.fullmatch(r"\d+", str(value)):
        raise DataError(f"{where}: uniqueDeviceCountが0以上の整数でない: {value!r}")
    return int(value)


def labels_from_rows(rows: list[dict], location: str) -> pd.DataFrame:
    """wait_labelsの行を検証し、1つのlocationの分を返す。列は LABEL_COLUMNS。"""
    cleaned = []
    for i, row in enumerate(rows, start=1):
        where = f"ラベルの{i}件目"
        missing = [c for c in LABEL_COLUMNS if c != "visitId" and row.get(c) in (None, "")]
        if missing:
            raise DataError(f"{where}: {', '.join(missing)}が無い")
        try:
            wait = float(row["waitMinutes"])
        except (TypeError, ValueError) as error:
            raise DataError(f"{where}: waitMinutesが数値でない: {row['waitMinutes']!r}") from error
        if not 0 <= wait <= MAX_WAIT_MINUTES:  # NaNもここで弾く
            raise DataError(f"{where}: waitMinutesが0〜{MAX_WAIT_MINUTES}分の範囲に無い: {wait}")
        if row["source"] not in SOURCES:
            raise DataError(f"{where}: sourceは{sorted(SOURCES)}のどれか: {row['source']!r}")
        cleaned.append({
            "visitId": row.get("visitId") or None,
            "location": row["location"],
            "joinedAt": parse_time(row["joinedAt"], f"{where}のjoinedAt"),
            "waitMinutes": wait,
            "source": row["source"],
        })

    labels = pd.DataFrame(cleaned, columns=LABEL_COLUMNS)
    labels = labels[labels["location"] == location].sort_values("joinedAt").reset_index(drop=True)
    if labels.empty:
        raise DataError(f"location「{location}」のラベルが1件も無い")
    ids = labels["visitId"].dropna()
    if ids.duplicated().any():
        raise DataError(f"同じvisitIdのラベルが2件以上ある: {ids[ids.duplicated()].iloc[0]!r}")
    if is_synthetic(labels) and (labels["source"] != "synthetic").any():
        raise DataError("合成データのラベルと本物のラベルが混ざっている")
    return labels


def is_synthetic(labels: pd.DataFrame) -> bool:
    return bool((labels["source"] == "synthetic").any())


def read_rows(path: str | Path) -> list[dict]:
    """.csv、.json（配列）、.jsonl（1行に1件）を読む。値の検証はしない。"""
    path = Path(path)
    if not path.is_file():
        raise DataError(f"ファイルが無い: {path}")
    try:
        if path.suffix == ".csv":
            # 文字列のまま読む。型の変換と検証はlabels_from_rowsで行う
            rows = pd.read_csv(path, dtype=str, keep_default_na=False).to_dict("records")
        elif path.suffix == ".jsonl":
            rows = [json.loads(line) for line in path.read_text("utf-8").splitlines() if line.strip()]
        elif path.suffix == ".json":
            rows = json.loads(path.read_text("utf-8"))
        else:
            raise DataError(f"読めるのは.csv、.json、.jsonl: {path}")
    except (json.JSONDecodeError, pd.errors.ParserError, pd.errors.EmptyDataError) as error:
        raise DataError(f"{path}を読めない: {error}") from error
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise DataError(f"{path}: 行の配列になっていない")
    return rows


def load_counts(path: str | Path, location: str) -> pd.DataFrame:
    if Path(path).suffix == ".csv":
        raise DataError("台数は入れ子の形なので、CSVでは読めない。.jsonか.jsonlにする")
    return counts_from_runs(read_rows(path), location)


def load_labels(path: str | Path, location: str) -> pd.DataFrame:
    return labels_from_rows(read_rows(path), location)


def load_from_bigquery(dataset: str, since: str, location: str) -> tuple[pd.DataFrame, pd.DataFrame]:
    """BigQueryから台数とラベルを読む。datasetは「プロジェクト.データセット」、sinceは時差つきの時刻。

    注意: まだ本物のBigQueryでは一度も動かしていない（テーブルもまだ無い）。
    """
    if not re.fullmatch(r"[a-z0-9-]+\.\w+", dataset):
        raise DataError(f"「プロジェクト.データセット」の形で指定する: {dataset!r}")
    from google.cloud import bigquery  # 使うときだけ要る（pip install -e ".[bigquery]"）

    client = bigquery.Client(project=dataset.split(".")[0], location="asia-northeast1")
    config = bigquery.QueryJobConfig(
        maximum_bytes_billed=MAX_BYTES_BILLED,
        query_parameters=[
            bigquery.ScalarQueryParameter("since", "TIMESTAMP", parse_time(since, "since").to_pydatetime()),
        ],
    )

    def query(sql: str) -> list[dict]:
        return [dict(row.items()) for row in client.query(sql, job_config=config).result()]

    runs = query(
        "SELECT windowStart, computedAt, configHash, locations "
        f"FROM `{dataset}.aggregate_runs` WHERE windowStart >= @since"
    )
    labels = query(
        f"SELECT {', '.join(LABEL_COLUMNS)} FROM `{dataset}.wait_labels` WHERE joinedAt >= @since"
    )
    return counts_from_runs(runs, location), labels_from_rows(labels, location)
