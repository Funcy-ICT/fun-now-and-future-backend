# 食堂の待ち時間の推定（ml/）

「今、列に並んだら何分待つか」を、5分ごとの台数から推定する。設計の理由は[ADR 0022](../docs/adr/0022-wait-time-model-in-python.md)。

**本物のデータはまだ無い。** 今は合成データで動かしている。合成データでの成績は、コードが動くことを示すだけで、本物の食堂での精度は何も示さない。

## 準備

Python 3.12以上（CIは3.13）。`ml/`の中で実行する。

```bash
cd ml
python3 -m venv .venv
source .venv/bin/activate    # Windows（PowerShell）は .venv\Scripts\Activate.ps1
pip install -e ".[dev]"
pytest
```

## 動かす

```bash
# 1. 合成データを作る（data/synthetic/ に書く。gitには入らない）
python -m fnaf_ml generate

# 2. 評価して、モデルを保存する（models/wait.json）
python -m fnaf_ml train --counts data/synthetic/aggregate_runs.jsonl --labels data/synthetic/wait_labels.csv

# 3. 指定した時刻に並んだときの待ち時間を出す
python -m fnaf_ml predict --counts data/synthetic/aggregate_runs.jsonl --at 2026-11-27T12:20:00+09:00

# 先の待ち時間。11:50の時点で、12:20に並んだ場合を予測する
python -m fnaf_ml predict --counts data/synthetic/aggregate_runs.jsonl --at 2026-11-27T12:20:00+09:00 --now 2026-11-27T11:50:00+09:00
```

時刻には、必ず`+09:00`か`Z`を付ける。無いとエラーになる（日本時間とUTCの取り違えを防ぐため）。

## モデル

| 名前 | 中身 |
| --- | --- |
| `baseline` | 過去の同じ曜日・同じ15分の平均。台数は見ない |
| `people_flow` | 台数＝列＋席と考え、列の人数を処理の速さで割る |
| `ridge` | 台数、傾き、時刻、曜日の足し算（リッジ回帰） |

先の待ち時間は、時刻から台数を予測し（同じ曜日・同じ窓の平均）、それを上のモデルに入れて出す。

## 評価の読み方

- テストする日ごとに、前の日までのデータだけで学習し直す。台数は、その時刻までに集計が済んだ窓（窓が閉じて約1分後）だけを使う
- `train`は、`baseline`に勝ったかを次の3つで答える
  - **出してよい**: 平均誤差が`baseline`より小さく、差が偶然とは考えにくい
  - **出さない**: 負けたか、差が偶然かもしれない
  - **判定できない**: テストが10日か30件に満たない（その前に、学習だけに使う10日が要る）
- `predict`の最後の行が、サイネージに出す値。「出してよい」のモデルが無ければ「出さない」になる

## 本物のデータに切り替える

コードは変えず、`train`に渡すファイルを替える。テーブルの列は`cloud/bigquery/`にある。

1. **台数**（`aggregate_runs`）: `AGGREGATE_RUNS_TOPIC`を設定しないと貯まらない（[手順](../docs/deploy.md#集計の履歴を足すとき)）。BigQueryからJSONで書き出し、`--counts`に渡す
2. **ラベル**（`wait_labels`）: アプリの分も手で測った分も、次の1つの形にする。`--labels`に渡す

   | 列 | 中身 |
   | --- | --- |
   | `visitId` | 来店のID。手で測って無ければ空でよい。名前や端末のIDなど、人が分かるものは入れない |
   | `location` | 台数と同じ値（`cafeteria`） |
   | `joinedAt` | 列に並んだ時刻。`2027-01-12T12:15:00+09:00`の形 |
   | `waitMinutes` | 並んでから受け取るまでの分。小数でよい。秒ではない |
   | `source` | `app`か`manual`（`synthetic`は合成データ用で、本物とは混ぜられない） |

3. 食堂の営業時間に合わせて、`fnaf_ml/features.py`の`LUNCH_START`と`LUNCH_END`を直す（今は10:30〜14:30の仮の値）

本物の台数とラベルは、公開リポジトリに入れない（`data/`は`.gitignore`にある）。

BigQueryから直接読む`train --bigquery プロジェクト.データセット --since 時刻`もある（`pip install -e ".[bigquery]"`と認証が要る）が、**本物のBigQueryではまだ一度も動かしていない**。

## ファイル

| ファイル | 中身 |
| --- | --- |
| `fnaf_ml/data.py` | 読み込みと検証 |
| `fnaf_ml/synth.py` | 合成データ |
| `fnaf_ml/features.py` | ある時刻に使ってよい台数だけから、特徴量を作る |
| `fnaf_ml/models.py` | モデル。足すときは`WAIT_MODELS`に入れると、評価にも加わる |
| `fnaf_ml/evaluate.py` | 評価と判定 |
| `fnaf_ml/__main__.py` | コマンド |
