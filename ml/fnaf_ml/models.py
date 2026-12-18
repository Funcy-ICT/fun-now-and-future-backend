"""待ち時間のモデル3つと、台数の予測。

待ち時間のモデルの形はどれも同じ:
  fit(x, y)  x: features.buildの表、y: 待ち時間（分）
  predict(x) 待ち時間（分）の配列
  params     学習した値。JSONにそのまま書ける形（JSONから読んだ値を渡せば、学習せずに使える）
pickleを使わないのは、読むだけでコードが実行されうることと、ライブラリの版が変わると読めなくなることを避けるため。
"""

import numpy as np
import pandas as pd

from .data import to_jst
from .features import LUNCH_END, LUNCH_START


class SlotMean:
    """曜日×時間帯の平均。1件も無ければ、全曜日の同じ時間帯、それも無ければ全体の平均を使う。"""

    def __init__(self, slot_minutes: int, params: dict | None = None):
        self.slot_minutes = slot_minutes
        self.params = params

    def fit(self, weekday, minute, values) -> "SlotMean":
        table = pd.DataFrame({"weekday": weekday, "slot": self._slot(minute), "value": values})
        self.params = {
            "weekdaySlot": self._means(table, table["weekday"].astype(str) + "-" + table["slot"].astype(str)),
            "slot": self._means(table, table["slot"].astype(str)),
            "all": float(table["value"].mean()),
        }
        return self

    def predict(self, weekday, minute) -> np.ndarray:
        p = self.params
        return np.array([
            p["weekdaySlot"].get(f"{w}-{s}", p["slot"].get(str(s), p["all"]))
            for w, s in zip(weekday, self._slot(minute))
        ], dtype=float)

    def _slot(self, minute) -> np.ndarray:
        return (np.asarray(minute) // self.slot_minutes).astype(int)

    @staticmethod
    def _means(table: pd.DataFrame, key: pd.Series) -> dict:
        return {k: float(v) for k, v in table.groupby(key)["value"].mean().items()}


class Baseline:
    """過去の同じ曜日・同じ時間帯（15分）の平均。台数は見ない。ほかのモデルは、これに勝たなければ使わない。"""

    name = "baseline"

    def __init__(self, params: dict | None = None):
        self._mean = SlotMean(15, params)

    @property
    def params(self) -> dict:
        return self._mean.params

    def fit(self, x: pd.DataFrame, y: np.ndarray) -> "Baseline":
        self._mean.fit(x["weekday"], x["minute"], y)
        return self

    def predict(self, x: pd.DataFrame) -> np.ndarray:
        return self._mean.predict(x["weekday"], x["minute"])


class PeopleFlow:
    """人の流れのモデル。台数 N = 列 Q + 席 S と考え、列の人数を処理の速さで割って待ち時間にする。

    昼の初め（列も席も0）から5分ずつ、受け取った人数を積み上げて、席にいる人数（直近τ分に受け取った人）を出す。
    列が続いているあいだは S = μτ になり、Q = N − μτ、W = Q / μ と同じになる。
    待ち時間のラベルだけでは、μ（人／分）と k（1人あたりの台数）は分けられないので、積の rate = k×μ（台／分）を合わせる。
    """

    name = "people_flow"
    RATES = np.geomspace(1, 40, 25)
    EATING = np.arange(5, 47.5, 2.5)

    def __init__(self, params: dict | None = None):
        self.params = params

    def fit(self, x: pd.DataFrame, y: np.ndarray) -> "PeopleFlow":
        rate, eating = (grid.ravel() for grid in np.meshgrid(self.RATES, self.EATING))
        wait = self._queue_wait(x["history"], rate, eating)  # ラベル × 候補
        y = np.asarray(y)[:, None]
        service = np.clip((y - wait).mean(axis=0), 0, 5)
        best = int(((wait + service - y) ** 2).mean(axis=0).argmin())
        self.params = {
            "devicesPerMinute": float(rate[best]),
            "eatingMinutes": float(eating[best]),
            "serviceMinutes": float(service[best]),  # 列が無くても、受け取るまでにかかる時間
        }
        return self

    def predict(self, x: pd.DataFrame) -> np.ndarray:
        p = self.params
        wait = self._queue_wait(x["history"], np.array([p["devicesPerMinute"]]), np.array([p["eatingMinutes"]]))
        return wait[:, 0] + p["serviceMinutes"]

    @staticmethod
    def _queue_wait(histories, rate: np.ndarray, eating: np.ndarray) -> np.ndarray:
        """最新の窓の時点の Q / rate。行がhistory、列がパラメータの候補。"""
        last = np.array([len(h) - 1 for h in histories])
        steps = last.max() + 1
        present = np.array([np.pad(h, (0, steps - len(h))) for h in histories])
        columns = np.arange(len(rate))
        served = np.zeros((steps + 1, len(last), len(rate)))  # served[j]: j番目の窓の前までに受け取った台数
        queue = np.zeros((steps, len(last), len(rate)))
        for j in range(steps):
            # τ分前までに受け取った台数は、もう帰ったとみなす。窓の間は直線で補う
            before = np.clip(j + 1 - eating / 5, 0, j)
            low = np.floor(before).astype(int)
            high = np.minimum(low + 1, j)
            left = served[low, :, columns].T * (1 - (before - low)) + served[high, :, columns].T * (before - low)
            waiting = np.maximum(present[:, [j]] - (served[j] - left), 0)
            now_served = np.minimum(waiting, rate * 5)
            served[j + 1] = served[j] + now_served
            queue[j] = waiting - now_served
        return queue[last, np.arange(len(last))] / rate


class Ridge:
    """リッジ回帰。台数、傾き、時刻、曜日の足し算で待ち時間を出す。ラベルが少なくても暴れないよう、係数を小さく抑える。"""

    name = "ridge"
    ALPHA = 10.0  # 合成データでは調整していない。本物のラベルが貯まったら見直す

    def __init__(self, params: dict | None = None):
        self.params = params

    def fit(self, x: pd.DataFrame, y: np.ndarray) -> "Ridge":
        z = self._columns(x)
        mean, scale = z.mean(axis=0), z.std(axis=0)
        scale[scale < 1e-9] = 1.0  # 学習に1つの値しか無い列（出てこない曜日など）
        z = (z - mean) / scale
        y = np.asarray(y, dtype=float)
        coef = np.linalg.solve(z.T @ z + self.ALPHA * np.eye(z.shape[1]), z.T @ (y - y.mean()))
        self.params = {
            "mean": mean.tolist(), "scale": scale.tolist(), "coef": coef.tolist(), "intercept": float(y.mean()),
        }
        return self

    def predict(self, x: pd.DataFrame) -> np.ndarray:
        p = self.params
        z = (self._columns(x) - np.array(p["mean"])) / np.array(p["scale"])
        return np.maximum(z @ np.array(p["coef"]) + p["intercept"], 0)

    @staticmethod
    def _columns(x: pd.DataFrame) -> np.ndarray:
        hour = x["minute"] / 60 - 12.25  # 昼の山のあたりを0にする
        weekdays = [(x["weekday"] == d).astype(float) for d in range(1, 6)]
        return np.column_stack([x["count"], x["slope"], hour, hour**2, *weekdays]).astype(float)


WAIT_MODELS = {model.name: model for model in (Baseline, PeopleFlow, Ridge)}


class CountForecast:
    """時刻から台数を予測する。同じ曜日・同じ窓の平均。待ち時間のモデルにつなぐと、先の待ち時間になる。"""

    def __init__(self, params: dict | None = None):
        self._mean = SlotMean(5, params)

    @property
    def params(self) -> dict:
        return self._mean.params

    def fit(self, counts: pd.DataFrame) -> "CountForecast":
        jst = to_jst(counts["windowStart"])
        minute = jst.dt.hour * 60 + jst.dt.minute
        lunch = (minute >= LUNCH_START) & (minute < LUNCH_END)
        weekday = (jst.dt.day_of_week + 1) % 7
        self._mean.fit(weekday[lunch], minute[lunch], counts["count"][lunch])
        return self

    def predict(self, weekday: int, minutes: np.ndarray) -> np.ndarray:
        """minutesは窓の始まり（日本時間の0時からの分）。"""
        return self._mean.predict([weekday] * len(minutes), minutes)
