"""ある時刻の予測に使う特徴量を作る。

未来の情報が混ざらないよう、台数は必ず「その時刻までにavailableAtが来ている窓」だけを使う。
モデルは台数の表を直接読まず、ここで作った表だけを受け取る。
"""

import numpy as np
import pandas as pd

from .data import AGGREGATE_DELAY, WINDOW, jst_weekday, to_jst

LUNCH_START, LUNCH_END = 10 * 60 + 30, 14 * 60 + 30  # 扱う時間帯（日本時間の0時からの分）。営業時間に合わせて直す
STALE = pd.Timedelta(minutes=15)  # 最新の窓の始まりがこれ以上前なら使わない（サイネージのstaleと同じ）
SLOPE_WINDOWS = 3  # 傾きは、最新の窓と、その3つ前（15分前）の差から出す


def build(counts: pd.DataFrame, times: pd.Series, known_at: pd.Series | None = None, forecast=None) -> pd.DataFrame:
    """timesの時刻ごとに1行の表を返す。

    known_atは予測を出す時刻（省略するとtimesと同じ＝今の待ち時間）。timesより前にすると先の予測になり、
    まだ見えていない窓の台数を、forecast（models.CountForecast）で埋める。

    day, weekday, minute: 日本時間の日付、曜日（日曜が0）、0時からの分
    history: LUNCH_STARTから最新の窓までの、5分ごとの台数。途中の欠測は前後から補間する
    count, slope: 最新の窓の台数と、5分あたりの増え方。台数が古いか無いときは、historyも含めて欠損
    """
    times = pd.Series(list(times))
    known_at = times if known_at is None else pd.Series(list(known_at))
    jst = to_jst(times)
    x = pd.DataFrame({
        "at": times,
        "day": jst.dt.date,
        "weekday": [jst_weekday(t) for t in times],
        "minute": jst.dt.hour * 60 + jst.dt.minute + jst.dt.second / 60,
    })
    counts = counts.sort_values("windowStart")
    histories = [_history(counts, at, known, forecast) for at, known in zip(times, known_at)]
    x["history"] = pd.Series(histories, dtype=object)
    x["count"] = [np.nan if h is None else h[-1] for h in histories]
    x["slope"] = [np.nan if h is None else _slope(h) for h in histories]
    return x


def _slope(history: np.ndarray) -> float:
    back = min(SLOPE_WINDOWS, len(history) - 1)
    return (history[-1] - history[-1 - back]) / back if back else 0.0


def _history(counts: pd.DataFrame, at: pd.Timestamp, known_at: pd.Timestamp, forecast) -> np.ndarray | None:
    midnight = at.tz_convert("Asia/Tokyo").normalize()
    first = midnight + pd.Timedelta(minutes=LUNCH_START)
    if not first <= at < midnight + pd.Timedelta(minutes=LUNCH_END):
        return None

    usable = counts[
        (counts["availableAt"] <= min(at, known_at)) & (counts["windowStart"] >= first) & (counts["windowStart"] < at)
    ]
    steps = ((usable["windowStart"] - first) // WINDOW).to_numpy(dtype=int)
    values = usable["count"].to_numpy(dtype=float)

    if forecast is not None:
        last = int((at - AGGREGATE_DELAY - first) // WINDOW) - 1  # atの時点で使えるはずの、最新の窓
        future = np.arange(steps[-1] + 1 if len(steps) else 0, last + 1)
        steps = np.concatenate([steps, future])
        values = np.concatenate([values, forecast.predict(jst_weekday(at), LUNCH_START + 5 * future)])
    elif len(steps) and at - usable["windowStart"].iloc[-1] >= STALE:
        return None

    if not len(steps):
        return None
    return np.interp(np.arange(steps[-1] + 1), steps, values)
