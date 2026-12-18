import json
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pandas as pd
import pytest
from conftest import make_run

from fnaf_ml import data

BIGQUERY = Path(__file__).parents[2] / "cloud" / "bigquery"
LABEL = {
    "visitId": "v1", "location": "cafeteria", "joinedAt": "2026-12-21T12:15:00+09:00",
    "waitMinutes": "6.5", "source": "manual",
}


def test_ラベルの列がBigQueryのテーブル定義と一致する():
    fields = json.loads((BIGQUERY / "wait_labels.schema.json").read_text("utf-8"))
    assert [f["name"] for f in fields] == data.LABEL_COLUMNS
    assert [f["name"] for f in fields if f["mode"] == "NULLABLE"] == ["visitId"]


def test_台数で読む列がBigQueryのテーブル定義にある():
    fields = {f["name"]: f for f in json.loads((BIGQUERY / "aggregate_runs.schema.json").read_text("utf-8"))}
    assert {"windowStart", "computedAt", "configHash", "locations"} <= set(fields)
    assert {"location", "weekday", "uniqueDeviceCount"} <= {f["name"] for f in fields["locations"]["fields"]}


def test_曜日は日本時間で日曜が0():
    assert data.jst_weekday(pd.Timestamp("2026-12-20T14:59:59Z")) == 0  # 日本時間の日曜23:59
    assert data.jst_weekday(pd.Timestamp("2026-12-20T15:00:00Z")) == 1  # 日本時間の月曜0:00


def test_台数は指定したlocationだけをUTCで読む():
    run = make_run("2026-12-21T03:00:00.000Z", 42)
    run["locations"].append({"location": "bus-stop", "weekday": 1, "uniqueDeviceCount": 7, "stageTrace": []})
    counts = data.counts_from_runs([run, make_run("2026-12-21T03:05:00Z", 9, location="bus-stop")], "cafeteria")
    assert counts["count"].tolist() == [42]
    assert counts["windowStart"][0] == pd.Timestamp("2026-12-21T12:00:00+09:00")


def test_窓が使えるのは閉じた1分後で集計が遅れたらその時刻():
    counts = data.counts_from_runs([
        make_run("2026-12-21T03:00:00Z", computed="2026-12-21T03:05:30Z"),
        make_run("2026-12-21T03:05:00Z", computed="2026-12-21T03:20:00Z"),
    ], "cafeteria")
    assert counts["availableAt"].tolist() == [
        pd.Timestamp("2026-12-21T03:06:00Z"), pd.Timestamp("2026-12-21T03:20:00Z"),
    ]


def test_同じ窓が2回あれば先に計算された方を使う():
    first = make_run("2026-12-21T03:00:00Z", 50)
    again = make_run("2026-12-21T03:00:00Z", 2, computed="2026-12-21T03:08:00Z")
    assert data.counts_from_runs([again, first, first], "cafeteria")["count"].tolist() == [50]


def test_BigQueryから書き出した形も読める():
    run = make_run("2026-12-21 03:00:00 UTC", computed="2026-12-21 03:06:01 UTC")
    run["locations"][0].update(weekday="1", uniqueDeviceCount="42")
    assert data.counts_from_runs([run], "cafeteria")["count"].tolist() == [42]


@pytest.mark.parametrize(("run", "message"), [
    (make_run("2026-12-21T03:00:00", computed="2026-12-21T03:06:00Z", weekday=1), "1件目のwindowStart: 時差が無い"),
    (make_run("2026-12-20T15:00:00Z", weekday=0), "weekdayが0"),  # UTCの曜日を入れた場合
    (make_run("2026-12-21T03:02:00Z"), "5分の区切りでない"),
    (make_run("2026-12-21T03:00:00Z", count=-1), "0以上の整数でない"),
    (make_run("2026-12-21T03:00:00Z", count=None), "0以上の整数でない"),
    (make_run("2026-12-21T03:00:00Z", location="bus-stop"), "1件も無い"),
    ({"windowStart": "2026-12-21T03:00:00Z"}, "aggregate_runsの形になっていない"),
])
def test_不正な台数は理由を出して止める(run, message):
    with pytest.raises(data.DataError, match=message):
        data.counts_from_runs([run], "cafeteria")


def test_ラベルを読む():
    labels = data.labels_from_rows([{**LABEL, "visitId": ""}, LABEL, {**LABEL, "location": "bus-stop"}], "cafeteria")
    assert len(labels) == 2
    assert labels["waitMinutes"].tolist() == [6.5, 6.5]
    assert labels["joinedAt"][0] == pd.Timestamp("2026-12-21T03:15:00Z")


@pytest.mark.parametrize(("change", "message"), [
    ({"joinedAt": "2026-12-21T12:15:00"}, "時差が無い"),
    ({"joinedAt": "昼ごろ"}, "時刻として読めない"),
    ({"joinedAt": ""}, "joinedAtが無い"),
    ({"waitMinutes": "-1"}, "範囲に無い"),
    ({"waitMinutes": "390"}, "範囲に無い"),  # 秒で入れた場合
    ({"waitMinutes": "nan"}, "範囲に無い"),
    ({"waitMinutes": "6分"}, "数値でない"),
    ({"source": "app2"}, "sourceは"),
    ({"location": "bus-stop"}, "1件も無い"),
])
def test_不正なラベルは理由を出して止める(change, message):
    with pytest.raises(data.DataError, match=message):
        data.labels_from_rows([{**LABEL, **change}], "cafeteria")


def test_同じ来店の重複と合成データの混入を止める():
    with pytest.raises(data.DataError, match="同じvisitId"):
        data.labels_from_rows([LABEL, LABEL], "cafeteria")
    with pytest.raises(data.DataError, match="混ざっている"):
        data.labels_from_rows([LABEL, {**LABEL, "visitId": "v2", "source": "synthetic"}], "cafeteria")


def test_ファイルから読む(tmp_path):
    (tmp_path / "runs.json").write_text(json.dumps([make_run("2026-12-21T03:00:00Z", 42)]))
    (tmp_path / "runs.jsonl").write_text(json.dumps(make_run("2026-12-21T03:00:00Z", 42)) + "\n")
    (tmp_path / "labels.csv").write_text(",".join(LABEL) + "\n" + ",".join(LABEL.values()) + "\n")
    assert data.load_counts(tmp_path / "runs.json", "cafeteria")["count"].tolist() == [42]
    assert data.load_counts(tmp_path / "runs.jsonl", "cafeteria")["count"].tolist() == [42]
    assert data.load_labels(tmp_path / "labels.csv", "cafeteria")["waitMinutes"].tolist() == [6.5]


@pytest.mark.parametrize(("name", "text", "message"), [
    ("a.jsonl", "{", "読めない"),
    ("a.json", '{"windowStart": 1}', "行の配列になっていない"),
    ("a.csv", "x\n", "CSVでは読めない"),
    ("a.txt", "x", "読めるのは"),
])
def test_読めないファイルは理由を出して止める(tmp_path, name, text, message):
    (tmp_path / name).write_text(text)
    with pytest.raises(data.DataError, match=message):
        data.load_counts(tmp_path / name, "cafeteria")
    with pytest.raises(data.DataError, match="ファイルが無い"):
        data.load_counts(tmp_path / "none.json", "cafeteria")


def test_BigQueryの読み込みは行を同じ検証に通す(monkeypatch):
    """クライアントは偽物。SQLが本物のBigQueryで通るかは、ここでは確かめられない。"""
    sqls = []

    class Client:
        def __init__(self, project, location):
            assert (project, location) == ("demo-project", "asia-northeast1")

        def query(self, sql, job_config):
            sqls.append(sql)
            rows = [make_run("2026-12-21T03:00:00Z", 42)] if "aggregate_runs" in sql else [LABEL]
            return SimpleNamespace(result=lambda: rows)

    fake = SimpleNamespace(
        Client=Client, QueryJobConfig=lambda **kw: kw, ScalarQueryParameter=lambda *args: args,
    )
    cloud = ModuleType("google.cloud")
    cloud.bigquery = fake
    monkeypatch.setitem(sys.modules, "google", ModuleType("google"))
    monkeypatch.setitem(sys.modules, "google.cloud", cloud)
    counts, labels = data.load_from_bigquery("demo-project.demo", "2026-12-01T00:00:00+09:00", "cafeteria")
    assert (counts["count"].tolist(), labels["waitMinutes"].tolist()) == ([42], [6.5])
    assert all(">= @since" in sql for sql in sqls)
    with pytest.raises(data.DataError, match="プロジェクト.データセット"):
        data.load_from_bigquery("demo", "2026-12-01T00:00:00+09:00", "cafeteria")
