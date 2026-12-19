import numpy as np
import pandas as pd
import pytest

from fnaf_ml import evaluate as ev


def test_テストは学習に使う日より後の日だけ(synthetic):
    counts, labels = synthetic
    result = ev.evaluate(counts, labels)
    days = labels["joinedAt"].dt.tz_convert("Asia/Tokyo").dt.date
    assert result.predictions["day"].min() > sorted(days.unique())[ev.MIN_TRAIN_DAYS - 1]
    assert len(result.predictions) + result.skipped == (days >= sorted(days.unique())[ev.MIN_TRAIN_DAYS]).sum()


@pytest.mark.parametrize("lead", [0, 30])
def test_その日と先のデータを変えても予測は変わらない(synthetic, lead):
    counts, labels = synthetic
    before = ev.evaluate(counts, labels, lead).predictions
    day = sorted(before["day"].unique())[5]
    midnight = pd.Timestamp(day, tz="Asia/Tokyo")

    # その日以降のラベルの値と、翌日以降の台数を、でたらめな値にする
    changed_labels, changed_counts = labels.copy(), counts.copy()
    changed_labels.loc[labels["joinedAt"] >= midnight, "waitMinutes"] = 99.0
    changed_counts.loc[counts["windowStart"] >= midnight + pd.Timedelta(days=1), "count"] = 999
    after = ev.evaluate(changed_counts, changed_labels, lead).predictions

    names = list(ev.WAIT_MODELS)
    same = before["day"] <= day
    pd.testing.assert_frame_equal(before.loc[same, names], after.loc[same, names])
    assert not before.loc[~same, names].equals(after.loc[~same, names])  # この検査が空振りしていない確認


def test_同じ日の台数も予測の時刻より後なら変えても変わらない(synthetic):
    counts, labels = synthetic
    before = ev.evaluate(counts, labels).predictions
    last = labels["joinedAt"].iloc[-1]
    changed = counts.copy()
    changed.loc[counts["availableAt"] > last, "count"] = 999
    after = ev.evaluate(changed, labels).predictions
    pd.testing.assert_frame_equal(before, after)
    # 30分先の予測は、並ぶ30分前より後の台数を見ない
    changed.loc[counts["availableAt"] > last - pd.Timedelta(minutes=30), "count"] = 999
    names = list(ev.WAIT_MODELS)
    a, b = (ev.evaluate(c, labels, 30).predictions[names].iloc[-1] for c in (counts, changed))
    pd.testing.assert_series_equal(a, b)


def judge(gain, days=20, per_day=3):
    day = pd.Series(np.repeat(np.arange(days), per_day))
    return ev.judge(day, pd.Series(np.broadcast_to(gain, len(day)).astype(float)))


def test_平均に確かに勝ったときだけ出してよい(rng):
    assert judge(1 + rng.normal(0, 0.5, 60))[0] == ev.SHOW
    assert judge(0.1 + rng.normal(0, 5, 60))[0] == ev.HIDE  # 差が偶然の範囲
    assert judge(-0.5)[0] == ev.HIDE
    assert judge(0.0)[0] == ev.HIDE


def test_データが少なければ差が大きくても判定しない():
    assert judge(5.0, days=9, per_day=10)[0] == ev.UNKNOWN
    assert judge(5.0, days=10, per_day=2)[0] == ev.UNKNOWN


def test_テストできる日が無いときも判定できないと答える(synthetic):
    counts, labels = synthetic
    result = ev.evaluate(counts, labels.head(8))
    assert result.predictions.empty
    assert {s.verdict for s in result.scores.values()} == {ev.UNKNOWN}


def test_台数の無いラベルは飛ばして数える(synthetic):
    counts, labels = synthetic
    last_day = labels["joinedAt"].iloc[-1].normalize()
    result = ev.evaluate(counts[counts["windowStart"] < last_day], labels)
    full = ev.evaluate(counts, labels)
    assert result.skipped == full.skipped + (full.predictions["day"] == last_day.date()).sum()
