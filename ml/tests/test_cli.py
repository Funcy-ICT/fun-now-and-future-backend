import json

import pytest

from fnaf_ml.__main__ import main


@pytest.fixture(scope="module")
def trained(tmp_path_factory):
    out = tmp_path_factory.mktemp("cli")
    assert main(["generate", "--out", str(out), "--days", "25"]) == 0
    files = ["--counts", str(out / "aggregate_runs.jsonl"), "--labels", str(out / "wait_labels.csv")]
    assert main(["train", *files, "--out", str(out / "wait.json")]) == 0
    return out


def predict(folder, *args):
    model, counts = str(folder / "wait.json"), str(folder / "aggregate_runs.jsonl")
    return main(["predict", "--model", model, "--counts", counts, *args])


def test_学習したモデルで今と先の待ち時間を出し合成データならサイネージに出さない(trained, capsys):
    assert predict(trained, "--at", "2026-11-06T12:30:00+09:00") == 0
    assert "出さない（合成データ" in capsys.readouterr().out
    assert predict(trained, "--at", "2026-11-06T12:30:00+09:00", "--now", "2026-11-06T11:30:00+09:00") == 0
    assert "people_flow" in capsys.readouterr().out


def test_台数が無い時刻は予測しない(trained, capsys):
    assert predict(trained, "--at", "2026-11-06T20:00:00+09:00") == 0
    assert "予測できない" in capsys.readouterr().out


@pytest.mark.parametrize(("verdicts", "expected"), [
    ({"people_flow": "出さない", "ridge": "出さない"}, "平均に勝ったモデルが無い"),
    ({"people_flow": "判定できない", "ridge": "判定できない"}, "平均に勝ったモデルが無い"),
    ({"people_flow": "出さない", "ridge": "出してよい"}, "（ridge）"),
])
def test_判定が出してよいのモデルだけをサイネージに出す(trained, tmp_path, capsys, verdicts, expected):
    saved = json.loads((trained / "wait.json").read_text("utf-8"))
    saved["synthetic"] = False
    for name, verdict in verdicts.items():
        saved["waitModels"][name]["verdict"] = verdict
    (tmp_path / "wait.json").write_text(json.dumps(saved), "utf-8")
    (tmp_path / "aggregate_runs.jsonl").write_bytes((trained / "aggregate_runs.jsonl").read_bytes())
    assert predict(tmp_path, "--at", "2026-11-06T12:30:00+09:00") == 0
    assert expected in capsys.readouterr().out.splitlines()[-1]


def test_誤りはメッセージを出して1で終わる(trained, capsys):
    assert predict(trained, "--at", "2026-11-06T12:30:00") == 1
    assert "時差が無い" in capsys.readouterr().err
    assert main(["train"]) == 1
    assert main(["predict", "--model", "none.json", "--counts", "x", "--at", "2026-11-06T12:30:00Z"]) == 1
