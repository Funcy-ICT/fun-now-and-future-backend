import numpy as np
import pandas as pd
import pytest

from fnaf_ml import data, synth


def make_run(window_start: str, count=10, weekday=None, computed=None, location="cafeteria") -> dict:
    start = pd.Timestamp(window_start)
    return {
        "windowStart": window_start,
        "computedAt": computed or (start + pd.Timedelta(minutes=6)).isoformat(),
        "configHash": "a",
        "locations": [{
            "location": location,
            "weekday": data.jst_weekday(start) if weekday is None else weekday,
            "uniqueDeviceCount": count,
            "stageTrace": [],
        }],
    }


def make_counts(start: str, values) -> pd.DataFrame:
    """startから5分ごとの台数。Noneの窓は欠測にする。"""
    first = pd.Timestamp(start)
    runs = [
        make_run((first + i * data.WINDOW).isoformat(), int(v)) for i, v in enumerate(values) if v is not None
    ]
    return data.counts_from_runs(runs, "cafeteria")


@pytest.fixture(scope="session")
def synthetic():
    runs, labels = synth.generate(days=25, labels_per_day=4, seed=1)
    return data.counts_from_runs(runs, "cafeteria"), data.labels_from_rows(labels, "cafeteria")


@pytest.fixture
def times():
    return lambda *values: pd.Series([pd.Timestamp(v) for v in values])


@pytest.fixture
def rng():
    return np.random.default_rng(0)
