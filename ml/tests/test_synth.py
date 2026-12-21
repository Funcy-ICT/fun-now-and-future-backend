from fnaf_ml import data, synth


def test_同じseedなら同じデータになる():
    assert synth.generate(days=3, seed=5) == synth.generate(days=3, seed=5)
    assert synth.generate(days=3, seed=5) != synth.generate(days=3, seed=6)


def test_書き出したファイルを本物と同じ関数で読める(tmp_path):
    runs, labels = synth.generate(days=10, labels_per_day=3)
    counts_path, labels_path = synth.write(runs, labels, tmp_path)
    counts = data.load_counts(counts_path, "cafeteria")
    read = data.load_labels(labels_path, "cafeteria")
    assert len(read) == 30
    assert data.is_synthetic(read)
    assert 0 < len(counts) < 10 * 60  # 欠測の窓がある
    assert set(counts["windowStart"].dt.tz_convert("Asia/Tokyo").dt.day_of_week) == {0, 1, 2, 3, 4}  # 平日だけ
