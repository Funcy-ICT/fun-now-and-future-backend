import json

import numpy as np
import pandas as pd
import pytest
from conftest import make_counts

from fnaf_ml import features
from fnaf_ml.models import WAIT_MODELS, Baseline, CountForecast, PeopleFlow


def table(rows):
    return pd.DataFrame(rows, columns=["weekday", "minute"])


def test_平均は枠が空なら全曜日のその時間帯それも空なら全体の平均():
    x = table([(1, 720), (1, 734), (2, 721), (2, 780)])
    model = Baseline().fit(x, np.array([4.0, 6.0, 11.0, 1.0]))
    # 月曜12時台前半、金曜の同じ時間帯（ラベル無し）、誰も測っていない時間帯
    assert model.predict(table([(1, 725), (5, 725), (1, 900)])).tolist() == [5.0, 7.0, 5.5]


def test_人の流れのモデルは列が続いているときN引くμτになる():
    # 席は「5台/分 × 20分 = 100台」で頭打ち。それを超えた分が列
    history = np.concatenate([np.linspace(0, 160, 6), np.full(10, 160.0)])
    model = PeopleFlow({"devicesPerMinute": 5.0, "eatingMinutes": 20.0, "serviceMinutes": 0.0})
    assert model.predict(pd.DataFrame({"history": [history]}))[0] == pytest.approx((160 - 100) / 5, abs=0.5)
    # 席に収まる台数なら、列は無い
    assert model.predict(pd.DataFrame({"history": [np.full(10, 20.0)]}))[0] == 0


def test_人の流れのモデルは自分で作ったラベルからパラメータを戻せる(rng):
    true = PeopleFlow({
        "devicesPerMinute": float(PeopleFlow.RATES[12]), "eatingMinutes": 20.0, "serviceMinutes": 1.0,
    })
    x = pd.DataFrame({"history": [np.cumsum(rng.uniform(0, 25, rng.integers(3, 20))) for _ in range(60)]})
    fitted = PeopleFlow().fit(x, true.predict(x))
    assert fitted.params == pytest.approx(true.params)


@pytest.mark.parametrize("name", WAIT_MODELS)
def test_どのモデルもJSONを経由して同じ予測を返し負にならない(name, synthetic):
    counts, labels = synthetic
    x = features.build(counts, labels["joinedAt"])
    x, y = x[x["count"].notna()], labels["waitMinutes"][x["count"].notna()]
    model = WAIT_MODELS[name]().fit(x, y)
    restored = WAIT_MODELS[name](json.loads(json.dumps(model.params)))
    np.testing.assert_allclose(restored.predict(x), model.predict(x))
    assert (model.predict(x) >= 0).all()


def test_台数の予測は同じ曜日の同じ窓の平均():
    counts = pd.concat([
        make_counts("2026-12-07T12:00:00+09:00", [100, 50]),  # 月曜
        make_counts("2026-12-14T12:00:00+09:00", [120]),  # 月曜
        make_counts("2026-12-15T12:00:00+09:00", [10]),  # 火曜
        make_counts("2026-12-14T20:00:00+09:00", [999]),  # 昼でないので使わない
    ])
    forecast = CountForecast().fit(counts)
    assert forecast.predict(1, np.array([720, 725])).tolist() == [110, 50]
    assert forecast.predict(2, np.array([720, 725])).tolist() == [10, 50]  # 火曜12:05は無いので全曜日
