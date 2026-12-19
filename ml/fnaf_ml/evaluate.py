"""時間の順を守った評価と、「サイネージに出してよいか」の判定。

テストする日ごとに、その前の日までのラベルだけで学習し直して、その日を予測する。毎日学習し直す運用と同じ形で、
同じ日のラベルが学習とテストの両方に入ることは無い。
"""

from dataclasses import dataclass

import numpy as np
import pandas as pd

from . import features
from .models import WAIT_MODELS, Baseline, CountForecast

MIN_TRAIN_DAYS = 10  # 最初のテストの日までに要る、ラベルのある日の数
MIN_TEST_DAYS = 10  # これより少なければ、勝ち負けを判定しない
MIN_TEST_LABELS = 30
WITHIN_MINUTES = 3

SHOW, HIDE, UNKNOWN = "出してよい", "出さない", "判定できない"


@dataclass
class Score:
    mae: float
    within: float  # 誤差がWITHIN_MINUTES分以内の割合
    verdict: str
    reason: str


@dataclass
class Evaluation:
    predictions: pd.DataFrame  # day, y と、モデルごとの予測の列
    skipped: int  # 台数が古いか無く、予測できなかったラベル
    scores: dict[str, Score]

    @property
    def days(self) -> int:
        return self.predictions["day"].nunique()


def evaluate(counts: pd.DataFrame, labels: pd.DataFrame, lead_minutes: int = 0) -> Evaluation:
    """lead_minutesが0なら今の待ち時間、0より大きければ、その分だけ前に出した先の予測を評価する。"""
    x = features.build(counts, labels["joinedAt"])
    y = labels["waitMinutes"].to_numpy()
    has_count = x["count"].notna()
    days = sorted(x["day"].unique())

    tested, skipped = [], 0
    for day in days[MIN_TRAIN_DAYS:]:
        train, test = has_count & (x["day"] < day), x["day"] == day
        if x.loc[train, "day"].nunique() < MIN_TRAIN_DAYS:
            continue
        x_test = x[test]
        if lead_minutes:
            at = x_test["at"]
            forecast = CountForecast().fit(counts_before(counts, day))
            x_test = features.build(counts, at, at - pd.Timedelta(minutes=lead_minutes), forecast)
        ok = x_test["count"].notna().to_numpy()
        skipped += int((~ok).sum())
        if not ok.any():
            continue
        result = pd.DataFrame({"day": day, "y": y[test][ok]})
        for name, model in WAIT_MODELS.items():
            result[name] = model().fit(x[train], y[train]).predict(x_test[ok])
        tested.append(result)

    columns = ["day", "y", *WAIT_MODELS]
    predictions = pd.concat(tested, ignore_index=True) if tested else pd.DataFrame(columns=columns)
    return Evaluation(predictions, skipped, score(predictions))


def counts_before(counts: pd.DataFrame, day) -> pd.DataFrame:
    """dayの0時（日本時間）までに使えるようになっていた台数。"""
    return counts[counts["availableAt"] <= pd.Timestamp(day, tz="Asia/Tokyo")]


def count_forecast_mae(counts: pd.DataFrame) -> float:
    """台数の予測（前日までの平均）の、昼の時間帯での平均誤差（台）。"""
    jst = counts["windowStart"].dt.tz_convert("Asia/Tokyo")
    day, minute = jst.dt.date, jst.dt.hour * 60 + jst.dt.minute
    lunch = (minute >= features.LUNCH_START) & (minute < features.LUNCH_END)
    errors = []
    for d in sorted(day[lunch].unique())[MIN_TRAIN_DAYS:]:
        today = lunch & (day == d)
        weekday = (pd.Timestamp(d).weekday() + 1) % 7
        predicted = CountForecast().fit(counts_before(counts, d)).predict(weekday, minute[today].to_numpy())
        errors.extend(np.abs(predicted - counts.loc[today, "count"]))
    return float(np.mean(errors)) if errors else float("nan")


def score(predictions: pd.DataFrame) -> dict[str, Score]:
    if predictions.empty:
        reason = f"テストできる日が無い（ラベルのある日が、{MIN_TRAIN_DAYS}日より多く要る）"
        return {name: Score(float("nan"), float("nan"), UNKNOWN, reason) for name in WAIT_MODELS}
    errors = {name: (predictions[name] - predictions["y"]).abs() for name in WAIT_MODELS}
    scores = {}
    for name, error in errors.items():
        if name == Baseline.name:
            verdict, reason = "基準", "ほかのモデルが勝つべき相手"
        else:
            verdict, reason = judge(predictions["day"], errors[Baseline.name] - error)
        scores[name] = Score(float(error.mean()), float((error <= WITHIN_MINUTES).mean()), verdict, reason)
    return scores


def judge(day: pd.Series, gain: pd.Series) -> tuple[str, str]:
    """gainは、ラベルごとの「平均の誤差 − モデルの誤差」（分）。大きいほどモデルが良い。

    同じ日のラベルは似た結果になるので、ラベルではなく日を単位に選び直して（ブートストラップ）、差の幅を出す。
    """
    per_day = gain.groupby(day).agg(["sum", "size"]).to_numpy()
    if len(per_day) < MIN_TEST_DAYS or len(gain) < MIN_TEST_LABELS:
        return UNKNOWN, (
            f"データが足りない（テストは{len(per_day)}日・{len(gain)}件。"
            f"{MIN_TEST_DAYS}日・{MIN_TEST_LABELS}件以上要る）"
        )
    if gain.mean() <= 0:
        return HIDE, f"平均より{-gain.mean():.2f}分悪い"
    picks = np.random.default_rng(0).integers(len(per_day), size=(5000, len(per_day)))
    sums = per_day[picks].sum(axis=1)
    low, high = np.percentile(sums[:, 0] / sums[:, 1], [2.5, 97.5])
    text = f"平均より{gain.mean():.2f}分良い（95%の幅 {low:.2f}〜{high:.2f}）"
    if low <= 0:
        return HIDE, f"{text}が、偶然の差かもしれない"
    return SHOW, text
