"""合成データを作る。本物のデータが無いあいだ、コードが動くかを確かめるためのもの。

客を1人ずつ動かすシミュレーションで、models.pyの式は使わない。同じ式で作ると、人の流れのモデルが
当たるのは当たり前になるため。式の仮定（食事時間が一定、全員が列に並ぶ、など）は、わざと破っている。
それでも数値はすべて仮の値なので、このデータでの成績は、本物の食堂での精度を何も示さない。
"""

import json
from pathlib import Path

import numpy as np
import pandas as pd

from .data import AGGREGATE_DELAY, WINDOW, jst_weekday

OPEN, CLOSE = 10 * 60, 15 * 60  # 台数を作る時間帯（日本時間の0時からの分）
CLASS_END, NEXT_CLASS = 12 * 60 + 10, 13 * 60 + 10  # 2限の終わりと、3限の始まり
CROWD = {1: 230, 2: 280, 3: 200, 4: 260, 5: 170}  # 曜日ごとの、およその来店者数（日曜が0）
SERVICE_MINUTES = [0.40, 0.50, 0.60]  # 3つの窓口の、1人あたりの平均の時間


def simulate_day(rng: np.random.Generator, weekday: int) -> tuple[pd.DataFrame, np.ndarray]:
    """1日分の客と、窓ごとの台数を作る。時刻はすべて日本時間の0時からの分。"""
    visitors = _visitors(rng, weekday)
    return visitors, _device_counts(rng, visitors)


def _visitors(rng: np.random.Generator, weekday: int) -> pd.DataFrame:
    total = rng.poisson(CROWD[weekday] * rng.lognormal(0, 0.2))  # 日によって人数が変わる
    after_class = rng.random(total) < 0.6
    class_end = CLASS_END + rng.normal(-3, 4)  # 早く終わる日も、延びる日もある
    arrivals = np.where(
        after_class,
        class_end + rng.gamma(2.0, 4.0, total),  # 2限の後にまとまって来る
        rng.normal(12 * 60 + 20, 45, total),  # 空きコマの人は、ばらばらに来る
    )
    free_until_late = rng.random(total) < 0.4  # 3限が無い人

    finish: list[list[float]] = [[], [], []]  # 窓口ごとの、並んだ人が受け取り終わる時刻
    rows = []
    for arrival, late in zip(np.sort(arrivals), free_until_late):
        joined = served = np.nan
        seated = arrival
        if rng.random() > 0.12:  # 残りは持ち込みで、列に並ばずに座る
            lengths = [sum(f > arrival for f in queue) for queue in finish]
            # 食べたいメニューの列に並ぶ人と、短い列を選ぶ人がいる
            k = int(rng.integers(3)) if rng.random() < 0.5 else int(np.argmin(lengths))
            if lengths[k] > 25 and rng.random() < 0.5:
                continue  # 列を見て帰る
            joined = arrival
            start = max(arrival, finish[k][-1] if finish[k] else 0.0)
            served = seated = start + rng.lognormal(np.log(SERVICE_MINUTES[k]), 0.5)
            finish[k].append(served)
        stay = rng.lognormal(np.log(20), 0.4)
        if rng.random() < 0.08 and not np.isnan(served):
            stay = 0.5  # 持ち帰り
        leave = seated + stay
        if not late and seated < NEXT_CLASS:
            leave = min(leave, max(seated + 5, NEXT_CLASS - rng.uniform(2, 12)))  # 3限に間に合うように出る
        rows.append((arrival, joined, served, leave))
    return pd.DataFrame(rows, columns=["arrival", "joined", "served", "leave"])


def _device_counts(rng: np.random.Generator, visitors: pd.DataFrame) -> np.ndarray:
    """5分の窓ごとの、見えたアドレスの数。1人あたり平均0.85台で、店員などの分も足す。"""
    devices = rng.choice([0, 1, 2], size=len(visitors), p=[0.3, 0.55, 0.15])
    arrive = np.repeat(visitors["arrival"].to_numpy(), devices)
    leave = np.repeat(visitors["leave"].to_numpy(), devices)
    counts = []
    for start in range(OPEN, CLOSE, 5):
        inside = np.minimum(leave, start + 5) - np.maximum(arrive, start)
        seen = rng.random(len(inside)) < 0.9 * np.clip(inside / 2, 0, 1)
        # アドレスは約15分ごとに変わるので、窓の中で変わった端末は2台に見える
        rotated = seen & (rng.random(len(inside)) < np.clip(inside, 0, 5) / 15)
        counts.append(seen.sum() + rotated.sum() + rng.poisson(6))
    return np.array(counts)


def generate(days: int = 40, labels_per_day: int = 4, seed: int = 0, start: str = "2026-10-05",
             location: str = "cafeteria") -> tuple[list[dict], list[dict]]:
    """平日days日分の、aggregate_runsの行と、wait_labelsの行を返す。"""
    rng = np.random.default_rng(seed)
    runs, labels = [], []
    for date in pd.bdate_range(start, periods=days, tz="Asia/Tokyo"):
        weekday = jst_weekday(date)
        visitors, counts = simulate_day(rng, weekday)

        missing = rng.random(len(counts)) < 0.03
        if rng.random() < 0.08:  # ノードが30分止まる日
            first = rng.integers(len(counts) - 6)
            missing[first:first + 6] = True
        for i in np.flatnonzero(~missing):
            window_start = date + pd.Timedelta(minutes=OPEN) + i * WINDOW
            computed = window_start + WINDOW + AGGREGATE_DELAY + pd.Timedelta(seconds=int(rng.integers(1, 5)))
            runs.append(_run(window_start, computed, weekday, location, int(counts[i])))

        joined = visitors.dropna(subset="joined")
        joined = joined[joined["joined"].between(11 * 60, 13 * 60 + 30)]
        picked = joined.sample(min(labels_per_day, len(joined)), random_state=rng)
        for n, visitor in enumerate(picked.sort_values("joined").itertuples(), start=1):
            joined_at = date + pd.Timedelta(minutes=round(visitor.joined, 1))
            wait = visitor.served - visitor.joined + rng.normal(0, 0.4)  # 測るときの誤差
            labels.append({
                "visitId": f"synthetic-{date:%Y%m%d}-{n}",
                "location": location,
                "joinedAt": joined_at.isoformat(),
                "waitMinutes": round(max(0.0, wait), 1),
                "source": "synthetic",
            })
    return runs, labels


def _run(window_start, computed, weekday: int, location: str, count: int) -> dict:
    return {
        "windowStart": _utc(window_start),
        "computedAt": _utc(computed),
        "configHash": "synthetic",
        "stagesJson": "[]",
        "locations": [
            {"location": location, "weekday": weekday, "uniqueDeviceCount": count, "stageTrace": []}
        ],
        "nodes": [{"nodeId": "synthetic-1", "location": location, "postCount": 5, "totalMacCount": count}],
    }


def _utc(ts: pd.Timestamp) -> str:
    return ts.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%S.000Z")


def write(runs: list[dict], labels: list[dict], out: str | Path) -> tuple[Path, Path]:
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    counts_path, labels_path = out / "aggregate_runs.jsonl", out / "wait_labels.csv"
    counts_path.write_text("".join(json.dumps(run) + "\n" for run in runs), "utf-8")
    pd.DataFrame(labels).to_csv(labels_path, index=False)
    return counts_path, labels_path
