import numpy as np
import pandas as pd
from conftest import make_counts

from fnaf_ml import features
from fnaf_ml.models import CountForecast

START = "2026-12-21T10:30:00+09:00"  # 月曜


def test_閉じて1分たった窓だけを使う(times):
    counts = make_counts(START, [10, 20, 30, 40])
    x = features.build(counts, times("2026-12-21T10:40:59+09:00", "2026-12-21T10:41:00+09:00"))
    assert x["count"].tolist() == [10, 20]
    assert x["slope"].tolist() == [0, 10]


def test_先の台数を変えても特徴量は変わらない(times):
    at = times("2026-12-21T11:02:00+09:00")
    counts = make_counts(START, range(10, 34))
    changed = counts.copy()
    changed.loc[changed["availableAt"] > at[0], "count"] = 999
    pd.testing.assert_frame_equal(features.build(counts, at), features.build(changed, at))
    assert features.build(counts, at)["count"][0] == 15  # 10:55の窓


def test_遅れて集計された窓は集計が済むまで使わない(times):
    counts = make_counts(START, [10, 20])
    counts.loc[1, "availableAt"] = pd.Timestamp("2026-12-21T10:48:00+09:00")
    x = features.build(counts, times("2026-12-21T10:44:00+09:00", "2026-12-21T10:48:00+09:00"))
    assert x["count"].tolist() == [10, 20]


def test_日付と曜日と時刻は日本時間(times):
    x = features.build(make_counts(START, [1]), times("2026-12-21T03:15:30Z"))
    assert (str(x["day"][0]), x["weekday"][0], x["minute"][0]) == ("2026-12-21", 1, 12 * 60 + 15.5)


def test_途中の欠測は補間する(times):
    x = features.build(make_counts(START, [10, None, None, 40]), times("2026-12-21T10:51:00+09:00"))
    np.testing.assert_allclose(x["history"][0], [10, 20, 30, 40])


def test_台数が古いか無いか営業時間の外なら欠損にする(times):
    counts = make_counts(START, [10, 20])
    x = features.build(counts, times(
        "2026-12-21T10:49:59+09:00",
        "2026-12-21T10:50:00+09:00",  # 最新の窓の始まりから15分
        "2026-12-21T10:35:00+09:00",  # まだ1つも使えない
        "2026-12-21T18:00:00+09:00",
        "2026-12-22T10:45:00+09:00",  # 前の日の台数は使わない
    ))
    assert x["count"].isna().tolist() == [False, True, True, True, True]


def test_先の予測は見えていない窓を台数の予測で埋める(times):
    forecast = CountForecast().fit(make_counts("2026-12-14T10:30:00+09:00", [100] * 24))  # 前の週
    counts = make_counts(START, [10, 20, 30, 40, 50, 60])
    at, known = times("2026-12-21T11:01:00+09:00"), times("2026-12-21T10:41:00+09:00")
    x = features.build(counts, at, known, forecast)
    np.testing.assert_allclose(x["history"][0], [10, 20, 100, 100, 100, 100])
    # 前の日に出す予測は、すべて台数の予測になる
    x = features.build(counts, at, times("2026-12-20T09:00:00+09:00"), forecast)
    np.testing.assert_allclose(x["history"][0], [100] * 6)
