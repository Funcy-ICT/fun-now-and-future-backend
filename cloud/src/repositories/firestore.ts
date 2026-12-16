import { db } from "../lib/firebase";
import { z } from "zod";
import { Timestamp, FieldPath, FieldValue } from "firebase-admin/firestore";
import { ScanEvent } from "../schema/scan_event";
import { FilterPipelineConfig, FilterPipelineConfigSchema } from "../schema/filter_pipeline";
import { RetentionConfig, RetentionConfigSchema, RetentionInput } from "../schema/retention";
import { BaselineConfig, BaselineConfigSchema } from "../schema/baseline_settings";
import { ConfigName, ConfigVersionConflictError, StoredConfig } from "../schema/config_meta";
import { NodesConfig, NodesConfigSchema } from "../schema/nodes_config";
import { NodeLastSeen, NodeLastSeenSchema } from "../schema/node_last_seen";
import { DailySummary, DailySummaryInput, DailySummarySchema } from "../schema/daily_summary";
import { ExcludedDayInput } from "../schema/excluded_day";
import { CongestionRecord, CongestionRecordInput, CongestionRecordSchema } from "../schema/congestion_record";
import { MaxDeviceSchema, MaxDeviceData, MaxDeviceInput } from "../schema/max_device";
import { NodeStatusSchema, NodeStatusData } from "../schema/node_status";
import { PrAssetSchema, PrAsset } from "../schema/pr_asset";
import { PostNotFoundError, ReviewedPost } from "../schema/review";
import { SignageWork, SignageWorkSchema } from "../schema/signage_work";
import { SignageValueChangeSchema, SignageValuesDocSchema, SignageValuesEntry, SignageValuesEntrySchema } from "../schema/signage_values";
import { SignageValues } from "../schema/signage_template";
import { SignageQrScan, SignageQrScanSchema } from "../schema/signage_qr_scan";
import { ScanDiagnosticsSchema, ScanDiagnostics } from "../schema/scan_diagnostics";
import { PendingScanEventSchema, PendingScanEvent } from "../schema/pending_scan_event";

// Firestoreのドキュメント名に使えない文字(/ 等)がlocationに紛れても壊れないようにするための最低限の変換
const sanitizeForDocId = (value: string): string => value.replace(/[^a-zA-Z0-9_-]/g, "_");


// pending_scansへの保存は、pub/subのプッシュを受ける処理側(controllers/pubsub_push.ts)が行う。

// 同じメッセージが2回届いても、同じドキュメントに上書きされて二重に数えないよう、IDをメッセージから決める。
// sendIdがあればnodeIdと組にする。無ければpub/subのmessageIdを使う(esp32の再送は防げないが、pub/subの再配信は防げる)。
export const pendingScanDocId = (event: ScanEvent, messageId: string): string =>
  event.sendId !== null
    ? `${sanitizeForDocId(event.nodeId)}__${sanitizeForDocId(event.sendId)}`
    : `msg__${sanitizeForDocId(messageId)}`;

export const savePendingScanEvent = async (event: ScanEvent, messageId: string): Promise<void> => {
  const { receivedAt, ...rest } = event;
  await db.collection("pending_scans").doc(pendingScanDocId(event, messageId)).set({
    ...rest,
    received_at: Timestamp.fromDate(new Date(receivedAt)),
  });
};

// 窓の範囲[windowStart, windowEnd)に受信したメッセージだけを読む。読んだドキュメントのIDも返し、削除に使う。
// 検証に失敗したドキュメントは集計に使わないが、窓の中にあるのでIDには含める。
export const getPendingScanEventsInWindow = async (
  windowStart: Timestamp,
  windowEnd: Timestamp,
): Promise<{ ids: string[]; scans: PendingScanEvent[] }> => {
  const snapshot = await db.collection("pending_scans")
    .where("received_at", ">=", windowStart)
    .where("received_at", "<", windowEnd)
    .get();

  const scans: PendingScanEvent[] = [];
  for (const doc of snapshot.docs) {
    const parsed = PendingScanEventSchema.safeParse(doc.data());
    if (!parsed.success) {
      console.error(`Invalid data in pending_scans document ${doc.id}:`, parsed.error.issues);
      continue;
    }
    scans.push(parsed.data);
  }
  return { ids: snapshot.docs.map(doc => doc.id), scans };
};

// 読んだドキュメントだけを消す。コレクションごと消すと、集計中に届いたデータを数えないまま消してしまう。
export const deletePendingScansByIds = async (ids: string[]): Promise<void> => {
  const collectionRef = db.collection("pending_scans");
  const batchSize = 500; // Firestoreのバッチ書き込みの上限は500件

  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = db.batch();
    for (const id of ids.slice(i, i + batchSize)) {
      batch.delete(collectionRef.doc(id));
    }
    await batch.commit();
  }

  console.info(`Deleted ${ids.length} documents from pending_scans collection.`);
};

// 窓に間に合わず遅れて届いたデータは、集計の対象にならず、読まれないまま残る。溜まり続けないよう、古いものを消す。
export const deleteStalePendingScans = async (before: Timestamp): Promise<void> => {
  const batchSize = 500;
  let totalDeleted = 0;

  while (true) {
    const snapshot = await db.collection("pending_scans").where("received_at", "<", before).limit(batchSize).get();
    if (snapshot.empty) break;

    const batch = db.batch();
    for (const doc of snapshot.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();
    totalDeleted += snapshot.size;
  }

  if (totalDeleted > 0) {
    console.info(`Deleted ${totalDeleted} stale documents from pending_scans collection.`);
  }
};

export async function getLatestSensorData(location: string) {
  const snapshot = await db.collection("sensorData")
    .where("location", "==", location)
    .orderBy("received_at", "desc")
    .limit(1)
    .get();
  return snapshot;
}

export const LocationsConfigSchema = z.object({
  ids: z.array(z.string().min(1)),
});

// /aggregateが対象とするlocationの一覧。スキャンデータに実際に含まれていたlocationだけを処理すると、
// ノードが落ちて何も送ってこなかったlocationのレコードが書けないため、事前に登録された一覧を正とする
export const getLocationIds = async (): Promise<string[]> => {
  const doc = await db.collection("config").doc("locations").get();
  if (!doc.exists) return [];

  const parsed = LocationsConfigSchema.safeParse(doc.data());
  if (!parsed.success) {
    console.error("Invalid data in config/locations:", parsed.error.issues);
    return [];
  }
  return parsed.data.ids;
};


export const getLatestCongestionRecord = async (location: string): Promise<CongestionRecord | null> => {
  const snapshot = await db.collection("congestion_records")
    .where("location", "==", location)
    .orderBy("windowStart", "desc")
    .limit(1)
    .get();

  if (snapshot.empty) return null;

  const parsed = CongestionRecordSchema.safeParse(snapshot.docs[0].data());
  if (!parsed.success) {
    console.error(`Invalid data in congestion_records document ${snapshot.docs[0].id}:`, parsed.error.issues);
    return null;
  }
  return parsed.data;
};

export const getCongestionRecordHistory = async (location: string, limit: number): Promise<CongestionRecord[]> => {
  const snapshot = await db.collection("congestion_records")
    .where("location", "==", location)
    .orderBy("windowStart", "desc")
    .limit(limit)
    .get();

  const result: CongestionRecord[] = [];
  for (const doc of snapshot.docs) {
    const parsed = CongestionRecordSchema.safeParse(doc.data());
    if (!parsed.success) {
      console.error(`Invalid data in congestion_records document ${doc.id}:`, parsed.error.issues);
      continue;
    }
    result.push(parsed.data);
  }
  return result;
};

// 過去の指定した時間のデータを取得する際に、必要な戻り値, 型を定義する
export interface ScanRecord {
  mac: string;
  nodeId: string;
  observed_at: Date;
  location: string;
};

// 過去の指定した時間のデータを取得する関数
export const getScansInWindow = async (start: Date, end: Date): Promise<ScanRecord[]> => {
  const snapshot = await db
    .collection("pending_scans")
    .where("observed_at", ">=", start)//dateで渡しても、SDKによりFirestoreのtimestamp型に変換されるので問題ない
    .where("observed_at", "<", end)
    .get();
  return snapshot.docs.map((doc) => ({
    ...toScanRecord(doc),
    ref: doc.ref,// deleteScanRecord関数で削除するために、ドキュメントの参照を返す
  }));
}

export const toScanRecord = (doc: FirebaseFirestore.QueryDocumentSnapshot): ScanRecord => {
  const data = doc.data();
  return {
    mac: data.mac,
    nodeId: data.nodeId,
    observed_at: data.observed_at.toDate(),
    location: data.location,
  };
}

export const getMaxDevice = async (location: string, weekday: number): Promise<MaxDeviceData | null> => {
  const doc = await db.collection("max_devices").doc(`${location}_${weekday}`).get();
  if (!doc.exists) return null;

  const parsed = MaxDeviceSchema.safeParse(doc.data());
  if (!parsed.success) {
    console.error(`Invalid data in max_devices document ${doc.id}:`, parsed.error.issues);
    return null;
  }
  return parsed.data;
};


// 自動採番を行うための関数
export async function getNextSequenceNumber(
  counterName: string
): Promise<number> {
  const counterRef = db.collection("counters").doc(counterName);

  const newNumber = await db.runTransaction(async (tx) => {
    const snap = await tx.get(counterRef);

    if (!snap.exists) {
      tx.set(counterRef, { current: 1 });
      return 1;
    }

    const current = snap.data()!.current as number;
    const next = current + 1;
    tx.update(counterRef, { current: next });
    return next;
  });

  return newNumber;
}

export const saving_node_health_status = async (stats: NodeStatusData[]): Promise<void> => {
  if (stats.length === 0) return;

  const batch = db.batch();
  const collection = db.collection("node_health_stats");

  for (const stat of stats) {
    const result = NodeStatusSchema.safeParse(stat);
    if (!result.success) {
      console.error("Validation failed:", result.error.issues);
      throw new Error("Invalid data for saving node health status");
    }
    const windowKey = result.data.windowStart.toDate().toISOString();
    //issue#1から変更。nodeId_windowStartの組み合わせで一意になるようにする
    batch.set(collection.doc(`${result.data.nodeId}_${windowKey}`), result.data);
  }

  await batch.commit();
};

export const saveCongestionRecords = async (
  records: CongestionRecordInput[],
  windowStart: Timestamp,
  configHash: string,
): Promise<void> => {
  if (records.length === 0) return;

  const batch = db.batch();
  const collection = db.collection("congestion_records");

  for (const record of records) {
    // 自動採番だと/aggregateがリトライされた際に同一(location, windowStart)が重複して書き込まれるため、決定的なIDにする
    const docId = `${sanitizeForDocId(record.location)}__${windowStart.toMillis()}`;
    batch.set(collection.doc(docId), {
      location: record.location,
      weekday: record.weekday,
      windowStart,
      uniqueDeviceCount: record.uniqueDeviceCount,
      configHash,
    });
  }

  await batch.commit();
};

export const saveScanDiagnostics = async (diagnostics: ScanDiagnostics): Promise<void> => {
  const result = ScanDiagnosticsSchema.safeParse(diagnostics);
  if (!result.success) {
    console.error("Validation failed:", result.error.issues);
    throw new Error("Invalid data for saving scan diagnostics");
  }

  const docId = `${sanitizeForDocId(result.data.location)}__${result.data.windowStart.toMillis()}`;
  await db.collection("scan_diagnostics").doc(docId).set(result.data);
};

// 読み取りに失敗した場合のフォールバック。既存の運用(companyId "004C" + isNearbyInfo必須、RSSI閾値-100、デバッグOFF)と同じ構成にする
const DEFAULT_FILTER_PIPELINE_CONFIG: FilterPipelineConfig = {
  stages: [
    { name: "dedupe" },
    { name: "companyFilter", allowedCompanyIds: ["004C"], requireNearbyInfo: true },
    { name: "rssiFilter", rssiThreshold: -100 },
  ],
  debugModeEnabled: false,
};

// sourceは、保存された値で動いているか(stored)、無いか検証に通らないので既定の構成で動いているか(default)。
// 検証に通らない値が保存されていても、集計は止まらずに既定の構成で動くので、管理画面で気づけるようにする
export const readFilterPipelineConfig = async (): Promise<StoredConfig<FilterPipelineConfig> & { source: "stored" | "default" }> => {
  const data = (await db.collection("config").doc("filter_pipeline").get()).data();
  const meta = readConfigMeta(data);
  if (data === undefined) return { value: DEFAULT_FILTER_PIPELINE_CONFIG, source: "default", ...meta };

  const parsed = FilterPipelineConfigSchema.safeParse(data);
  if (!parsed.success) {
    console.error("Invalid data in config/filter_pipeline:", parsed.error.issues);
    return { value: DEFAULT_FILTER_PIPELINE_CONFIG, source: "default", ...meta };
  }
  return { value: parsed.data, source: "stored", ...meta };
};

export const getFilterPipelineConfig = async (): Promise<FilterPipelineConfig> => (await readFilterPipelineConfig()).value;

export const getRetentionConfig = async (): Promise<RetentionConfig | null> => {
  const doc = await db.collection("config").doc("retention").get();
  if (!doc.exists) return null;

  const parsed = RetentionConfigSchema.safeParse(doc.data());
  if (!parsed.success) {
    console.error("Invalid data in config/retention:", parsed.error.issues);
    return null;
  }
  return parsed.data;
};

export const saveRetentionConfig = async (input: RetentionInput, updatedBy: string | null): Promise<void> => {
  await db.collection("config").doc("retention").set({
    ...input,
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy,
  });
};

// versionなどは履歴の側に持つので、履歴の前後の値からは外す
const CONFIG_META_KEYS = new Set(["version", "updatedAt", "updatedBy"]);
const withoutConfigMeta = (data: FirebaseFirestore.DocumentData): Record<string, unknown> =>
  Object.fromEntries(Object.entries(data).filter(([key]) => !CONFIG_META_KEYS.has(key)));

// versionが無いドキュメント(コンソールで作ったもの)は0とみなす
const configVersionOf = (data: FirebaseFirestore.DocumentData | undefined): number =>
  typeof data?.version === "number" ? data.version : 0;

const readConfigMeta = (data: FirebaseFirestore.DocumentData | undefined): Omit<StoredConfig<unknown>, "value"> => ({
  version: configVersionOf(data),
  updatedAt: data?.updatedAt instanceof Timestamp ? data.updatedAt : null,
  updatedBy: typeof data?.updatedBy === "string" ? data.updatedBy : null,
});

// ノードの設定。無いか検証に通らなければ、空として扱う(撤去済みのノードが無いだけで、集計には影響しない)
export const getNodesConfig = async (): Promise<StoredConfig<NodesConfig>> => {
  const data = (await db.collection("config").doc("nodes").get()).data();
  const meta = readConfigMeta(data);
  if (data === undefined) return { value: { nodes: {} }, ...meta };

  const parsed = NodesConfigSchema.safeParse(data);
  if (!parsed.success) {
    console.error("Invalid data in config/nodes:", parsed.error.issues);
    return { value: { nodes: {} }, ...meta };
  }
  return { value: parsed.data, ...meta };
};

const nodeLastSeenRef = () => db.collection("status").doc("node_last_seen");

// 無いか検証に通らなければ空として扱う。次に送ってきたノードから、また覚え直す
export const getNodeLastSeen = async (): Promise<NodeLastSeen> => {
  const doc = await nodeLastSeenRef().get();
  if (!doc.exists) return { nodes: {} };

  const parsed = NodeLastSeenSchema.safeParse(doc.data());
  if (!parsed.success) {
    console.error("Invalid data in status/node_last_seen:", parsed.error.issues);
    return { nodes: {} };
  }
  return parsed.data;
};

// 書くのは/aggregateだけなので、ドキュメント全体を置き換える
export const saveNodeLastSeen = async (lastSeen: NodeLastSeen): Promise<void> => {
  const result = NodeLastSeenSchema.safeParse(lastSeen);
  if (!result.success) {
    console.error("Validation failed:", result.error.issues);
    throw new Error("Invalid data for saving node last seen");
  }
  await nodeLastSeenRef().set(result.data);
};

// 管理画面からの設定の保存。versionを確かめてから、設定と履歴を1つのトランザクションで書き、新しいversionを返す。
// buildは今のドキュメントを受け取り、書く値を返す。画面から受け取らない項目(debugModeEnabledなど)の引き継ぎに使う。
export const updateConfigWithHistory = async (
  name: ConfigName,
  expectedVersion: number,
  build: (current: FirebaseFirestore.DocumentData | undefined) => Record<string, unknown>,
  updatedBy: string | null,
  configHash?: string,
): Promise<number> => {
  const configRef = db.collection("config").doc(name);

  return db.runTransaction(async (tx) => {
    const current = (await tx.get(configRef)).data();
    const currentVersion = configVersionOf(current);
    if (currentVersion !== expectedVersion) {
      throw new ConfigVersionConflictError(currentVersion);
    }

    const value = withoutConfigMeta(build(current));
    const version = currentVersion + 1;
    tx.set(configRef, { ...value, version, updatedAt: FieldValue.serverTimestamp(), updatedBy });
    // createなので、同じIDの履歴があればトランザクションごと失敗する。履歴が上書きされたり抜けたりしないようにするため
    tx.create(db.collection("config_history").doc(`${name}__${version}`), {
      name,
      version,
      before: current === undefined ? null : withoutConfigMeta(current),
      after: value,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy,
      ...(configHash === undefined ? {} : { configHash }),
    });
    return version;
  });
};

// 1日分の記録を読む。locationとweekdayの等価、windowStartの範囲なので、既存の複合インデックスに収まる。
export const getCongestionRecordsForDay = async (
  location: string,
  weekday: number,
  start: Timestamp,
  end: Timestamp,
): Promise<CongestionRecord[]> => {
  const snapshot = await db.collection("congestion_records")
    .where("location", "==", location)
    .where("weekday", "==", weekday)
    .where("windowStart", ">=", start)
    .where("windowStart", "<", end)
    .get();

  const result: CongestionRecord[] = [];
  for (const doc of snapshot.docs) {
    const parsed = CongestionRecordSchema.safeParse(doc.data());
    if (!parsed.success) {
      console.error(`Invalid data in congestion_records document ${doc.id}:`, parsed.error.issues);
      continue;
    }
    result.push(parsed.data);
  }
  return result;
};

const dailySummaryDocId = (location: string, date: string): string => `${sanitizeForDocId(location)}__${date}`;

// 複数の日をまとめて読む。getAllは1回の呼び出しで済み、存在しない日はnullで返す。
export const getDailySummaries = async (location: string, dates: string[]): Promise<Map<string, DailySummary>> => {
  const result = new Map<string, DailySummary>();
  if (dates.length === 0) return result;

  const refs = dates.map(date => db.collection("daily_summaries").doc(dailySummaryDocId(location, date)));
  const docs = await db.getAll(...refs);

  for (const doc of docs) {
    if (!doc.exists) continue;
    const parsed = DailySummarySchema.safeParse(doc.data());
    if (!parsed.success) {
      console.error(`Invalid data in daily_summaries document ${doc.id}:`, parsed.error.issues);
      continue;
    }
    result.set(parsed.data.date, parsed.data);
  }
  return result;
};

export const saveDailySummary = async (summary: DailySummaryInput): Promise<void> => {
  await db.collection("daily_summaries").doc(dailySummaryDocId(summary.location, summary.date)).set({
    ...summary,
    computedAt: FieldValue.serverTimestamp(),
  });
};

// 基準値の計算対象にするlocation。Firestoreにdistinctが無いので、直近の記録から重複を除いて取る。
// 事前登録(config/locations)は使わない(issue #32でaggregateから外したため)。
export const getRecentLocations = async (since: Timestamp): Promise<string[]> => {
  const snapshot = await db.collection("congestion_records").where("windowStart", ">=", since).get();
  return [...new Set(snapshot.docs.map(doc => doc.data().location as string))];
};

// 発行しない場合はこの関数を呼ばない。未発行ならドキュメントが無いまま、発行済みなら既存の値が残る(issue #24 Decision 7)。
export const saveMaxDevice = async (maxDevice: MaxDeviceInput): Promise<void> => {
  await db.collection("max_devices").doc(`${sanitizeForDocId(maxDevice.location)}_${maxDevice.weekday}`).set({
    ...maxDevice,
    computedAt: FieldValue.serverTimestamp(),
  });
};

export const saveExcludedDay = async (excluded: ExcludedDayInput): Promise<void> => {
  await db.collection("excluded_records").doc(`${sanitizeForDocId(excluded.location)}__${excluded.date}`).set({
    ...excluded,
    evaluatedAt: FieldValue.serverTimestamp(),
  });
};

// 基準値の計算に使う設定。ドキュメントが無ければnullを返し、呼び出し側がコードの既定値を使う。
// 項目ごとの検証はresolveSettingsで行うので、ここでは全体の形だけを見る。
export const getBaselineConfig = async (): Promise<BaselineConfig | null> => {
  const doc = await db.collection("config").doc("baseline").get();
  if (!doc.exists) return null;

  const parsed = BaselineConfigSchema.safeParse(doc.data());
  if (!parsed.success) {
    console.error("Invalid data in config/baseline:", parsed.error.issues);
    return null;
  }
  return parsed.data;
};

// 審査のある投稿(prAssets、signageWorks)の読み書き。コレクションとスキーマだけが違うので、共通にする
const reviewedPosts = <T extends ReviewedPost>(collection: string, schema: z.ZodType<T>) => {
  const readAll = async (query: FirebaseFirestore.Query): Promise<T[]> => {
    const result: T[] = [];
    for (const doc of (await query.get()).docs) {
      const parsed = schema.safeParse(doc.data());
      if (!parsed.success) {
        console.error(`Invalid data in ${collection} document ${doc.id}:`, parsed.error.issues);
        continue;
      }
      result.push(parsed.data);
    }
    return result;
  };

  // トランザクションの中で1件を読む。無いか、検証に通らなければ例外を投げる
  const getInTransaction = async (tx: FirebaseFirestore.Transaction, id: string): Promise<T> => {
    const doc = await tx.get(db.collection(collection).doc(id));
    if (!doc.exists) throw new PostNotFoundError(`${collection}/${id} is not found`);

    const parsed = schema.safeParse(doc.data());
    if (!parsed.success) {
      console.error(`Invalid data in ${collection} document ${id}:`, parsed.error.issues);
      throw new PostNotFoundError(`${collection}/${id} is invalid`);
    }
    return parsed.data;
  };

  return {
    getInTransaction,

    getApproved: (): Promise<T[]> => readAll(db.collection(collection).where("status", "==", "approved")),

    // 投稿した人の投稿を読む。並べ替えはアプリで行う。orderByを付けると複合インデックスが要るため(1人の投稿は多くない)
    getBySubmitter: (uid: string): Promise<T[]> =>
      readAll(db.collection(collection).where("submittedBy.uid", "==", uid)),

    // 投稿を保存する。idはUUIDで重ならないはずだが、重なっても前の投稿を上書きしないよう、createにする
    create: async (post: T): Promise<void> => {
      await db.collection(collection).doc(post.id).create(post);
    },

    // 1件を読む。無いか、検証に通らなければnull
    get: async (id: string): Promise<T | null> => {
      const doc = await db.collection(collection).doc(id).get();
      if (!doc.exists) return null;

      const parsed = schema.safeParse(doc.data());
      if (!parsed.success) {
        console.error(`Invalid data in ${collection} document ${id}:`, parsed.error.issues);
        return null;
      }
      return parsed.data;
    },

    // 状態を変える。読んだ後に別の操作(承認と取り下げが同時に来たときなど)で変わっていても上書きしないよう、
    // トランザクションの中で今のドキュメントをbuildに渡す。buildは、変えられなければ例外を投げ、変えるなら書く項目を返す
    update: (id: string, build: (current: T) => Partial<T>): Promise<T> =>
      db.runTransaction(async (tx) => {
        const current = await getInTransaction(tx, id);
        const updates = build(current);
        //書いた後の形も確かめる。通らない形で書くと、一覧から外れるだけで気づけないため
        const next = schema.parse({ ...current, ...updates });
        tx.update(db.collection(collection).doc(id), updates as FirebaseFirestore.UpdateData<FirebaseFirestore.DocumentData>);
        return next;
      }),
  };
};

const prAssets = reviewedPosts<PrAsset>("prAssets", PrAssetSchema);
export const getApprovedPrAssets = prAssets.getApproved;
export const createPrAsset = prAssets.create;
export const getPrAsset = prAssets.get;
export const updatePrAsset = prAssets.update;
export const getPrAssetsBySubmitter = prAssets.getBySubmitter;

const signageWorks = reviewedPosts<SignageWork>("signageWorks", SignageWorkSchema);
export const getApprovedSignageWorks = signageWorks.getApproved;
export const createSignageWork = signageWorks.create;
export const getSignageWork = signageWorks.get;
export const updateSignageWork = signageWorks.update;
export const getSignageWorksBySubmitter = signageWorks.getBySubmitter;

const signageValuesRef = () => db.collection("status").doc("signage_values");

// 作品の値を変える。作品、サイネージが読む写し、履歴を1つのトランザクションで書く。
// buildは今の作品を受け取り、変えられなければ例外を投げる。今と同じ値なら、何も書かない
export const updateSignageWorkValues = async (
  id: string,
  changedBy: { uid: string; email: string },
  changedAt: Timestamp,
  build: (current: SignageWork) => SignageValues,
): Promise<SignageValues> =>
  db.runTransaction(async (tx) => {
    const current = await signageWorks.getInTransaction(tx, id);
    const values = build(current);
    const keys = Object.keys(values);
    if (keys.length === Object.keys(current.values).length && keys.every(key => values[key] === current.values[key])) {
      return values;
    }

    tx.update(db.collection("signageWorks").doc(id), { values });
    const entry: SignageValuesEntry = { values, updatedAt: changedAt };
    //mergeFieldsにすると、この作品の項目だけが丸ごと入れ替わる(merge: trueでは、前の値の項目が残る)
    tx.set(signageValuesRef(), { works: { [id]: entry } }, { mergeFields: [new FieldPath("works", id)] });
    tx.create(db.collection("signage_value_history").doc(), SignageValueChangeSchema.parse({
      workId: id,
      templateId: current.templateId,
      before: current.values,
      after: values,
      changedBy,
      changedAt,
    }));
    return values;
  });

// 取り下げた作品の値を、写しから消す。写しが無ければ何もしない
export const deleteSignageValues = async (id: string): Promise<void> => {
  await signageValuesRef().set({ works: { [id]: FieldValue.delete() } }, { mergeFields: [new FieldPath("works", id)] });
};

// 全作品の値の写しを読む(1回の読み取り)。検証に通らない作品は、ログに残して飛ばす
export const getSignageValues = async (): Promise<Record<string, SignageValuesEntry>> => {
  const doc = await signageValuesRef().get();
  if (!doc.exists) return {};

  const parsed = SignageValuesDocSchema.safeParse(doc.data());
  if (!parsed.success) {
    console.error("Invalid data in status/signage_values:", parsed.error.issues);
    return {};
  }
  const result: Record<string, SignageValuesEntry> = {};
  for (const [id, value] of Object.entries(parsed.data.works)) {
    const entry = SignageValuesEntrySchema.safeParse(value);
    if (!entry.success) {
      console.error(`Invalid data of ${id} in status/signage_values:`, entry.error.issues);
      continue;
    }
    result[id] = entry.data;
  }
  return result;
};

// QRコードが読まれた記録を足す
export const saveSignageQrScan = async (scan: SignageQrScan): Promise<void> => {
  await db.collection("signage_qr_scans").add(SignageQrScanSchema.parse(scan));
};
