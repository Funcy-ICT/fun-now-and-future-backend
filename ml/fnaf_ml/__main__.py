"""コマンドの入口。使い方は README.md。"""

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from . import data, features, synth
from .evaluate import SHOW, WITHIN_MINUTES, Evaluation, count_forecast_mae, evaluate
from .models import WAIT_MODELS, CountForecast

LEAD_MINUTES = 30


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        args.run(args)
    except data.DataError as error:
        print(f"エラー: {error}", file=sys.stderr)
        return 1
    return 0


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m fnaf_ml", description="食堂の待ち時間の推定")
    commands = parser.add_subparsers(required=True)

    p = commands.add_parser("generate", help="合成データを作る")
    p.add_argument("--out", default="data/synthetic")
    p.add_argument("--days", type=int, default=40, help="平日の日数")
    p.add_argument("--labels-per-day", type=int, default=4)
    p.add_argument("--seed", type=int, default=0)
    p.set_defaults(run=run_generate)

    p = commands.add_parser("train", help="評価して、全部のデータで学習したモデルを保存する")
    p.add_argument("--counts", help="aggregate_runsの.jsonlか.json")
    p.add_argument("--labels", help="wait_labelsの.csv、.jsonl、.json")
    p.add_argument("--bigquery", metavar="PROJECT.DATASET", help="ファイルの代わりにBigQueryから読む（未検証）")
    p.add_argument("--since", help="--bigqueryのとき、この時刻以降を読む。例: 2027-01-12T00:00:00+09:00")
    p.add_argument("--location", default="cafeteria")
    p.add_argument("--out", default="models/wait.json")
    p.set_defaults(run=run_train)

    p = commands.add_parser("predict", help="指定した時刻に並んだときの待ち時間を出す")
    p.add_argument("--model", default="models/wait.json")
    p.add_argument("--counts", required=True)
    p.add_argument("--at", required=True, help="並ぶ時刻。例: 2026-11-27T12:20:00+09:00")
    p.add_argument("--now", help="予測を出す時刻。--atより前なら先の予測になる（省略すると--atと同じ）")
    p.set_defaults(run=run_predict)
    return parser


def run_generate(args) -> None:
    runs, labels = synth.generate(args.days, args.labels_per_day, args.seed)
    for path in synth.write(runs, labels, args.out):
        print(f"書いた: {path}")


def run_train(args) -> None:
    if args.bigquery:
        if not args.since or args.counts or args.labels:
            raise data.DataError("--bigqueryは--sinceと一緒に使い、--countsと--labelsは付けない")
        counts, labels = data.load_from_bigquery(args.bigquery, args.since, args.location)
    elif args.counts and args.labels:
        counts = data.load_counts(args.counts, args.location)
        labels = data.load_labels(args.labels, args.location)
    else:
        raise data.DataError("--countsと--labels、または--bigqueryと--sinceを指定する")

    synthetic = data.is_synthetic(labels)
    if counts["configHash"].nunique() > 1:
        print("注意: 途中でフィルタの設定（configHash）が変わっている。台数の意味が前後で違う\n")
    now = evaluate(counts, labels)
    print_evaluation("今の待ち時間", now, synthetic)
    print_evaluation(f"{LEAD_MINUTES}分先の待ち時間（台数の予測→待ち時間。参考）",
                     evaluate(counts, labels, LEAD_MINUTES), synthetic)
    print(f"台数の予測の平均誤差: {count_forecast_mae(counts):.1f}台\n")

    x = features.build(counts, labels["joinedAt"])
    ok = x["count"].notna()
    if not ok.any():
        raise data.DataError("台数とラベルの時刻が重なっていないので、学習できない")
    y = labels["waitMinutes"].to_numpy()
    saved = {
        "location": args.location,
        "synthetic": synthetic,
        "trainedThrough": str(x["day"].max()),
        "waitModels": {
            name: {
                "params": model().fit(x[ok], y[ok]).params,
                "verdict": now.scores[name].verdict,
                "mae": None if np.isnan(now.scores[name].mae) else now.scores[name].mae,
            }
            for name, model in WAIT_MODELS.items()
        },
        "countForecast": CountForecast().fit(counts).params,
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(saved, ensure_ascii=False, indent=1, allow_nan=False), "utf-8")
    print(f"保存した: {out}（人の流れのモデル: {saved['waitModels']['people_flow']['params']}）")


def print_evaluation(title: str, result: Evaluation, synthetic: bool) -> None:
    print(f"## {title}: テスト {result.days}日・{len(result.predictions)}件（台数が無く予測できない {result.skipped}件）")
    for name, s in result.scores.items():
        print(f"{name:12} 平均誤差 {s.mae:5.2f}分  {WITHIN_MINUTES}分以内 {s.within:4.0%}  {s.verdict}: {s.reason}")
    if synthetic:
        print("※ 合成データの結果。本物の食堂での精度も、サイネージに出してよいかも、これでは分からない")
    print()


def run_predict(args) -> None:
    path = Path(args.model)
    if not path.is_file():
        raise data.DataError(f"モデルが無い: {path}（先にtrainを実行する）")
    saved = json.loads(path.read_text("utf-8"))
    at = data.parse_time(args.at, "--at")
    now = data.parse_time(args.now, "--now") if args.now else at
    if now > at:
        raise data.DataError("--nowは--atより前にする")
    ahead = now < at
    if str(at.tz_convert("Asia/Tokyo").date()) <= saved["trainedThrough"]:
        print(f"注意: {saved['trainedThrough']}までのデータで学習したモデルなので、この日の成績は参考にならない")

    counts = data.load_counts(args.counts, saved["location"])
    forecast = CountForecast(saved["countForecast"]) if ahead else None
    x = features.build(counts, pd.Series([at]), pd.Series([now]), forecast)
    if x["count"].isna().any():
        print("予測できない（営業時間の外か、15分以内の台数が無い）。サイネージには出さない")
        return

    waits = {}
    for name, model in WAIT_MODELS.items():
        entry = saved["waitModels"][name]
        waits[name] = float(model(entry["params"]).predict(x)[0])
        print(f"{name:12} {waits[name]:4.1f}分  （今の待ち時間の判定: {entry['verdict']}）")

    passed = [name for name in waits if saved["waitModels"][name]["verdict"] == SHOW]
    if saved["synthetic"]:
        print("サイネージ: 出さない（合成データで学習したモデル）")
    elif ahead:
        print("サイネージ: 出さない（先の予測は参考。表示の判定は、今の待ち時間だけで行っている）")
    elif not passed:
        print("サイネージ: 出さない（平均に勝ったモデルが無い）")
    else:
        best = min(passed, key=lambda name: saved["waitModels"][name]["mae"])
        print(f"サイネージ: 待ち 約{round(waits[best])}分（{best}）")


if __name__ == "__main__":
    sys.exit(main())
