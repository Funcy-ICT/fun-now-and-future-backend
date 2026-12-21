import { randomUUID } from "crypto";
import { Timestamp } from "firebase-admin/firestore";
import { AuthUser } from "../schema/api/auth";
import { MySignageWorkDto, SignageStateDto, SignageWorkDto, SignageWorkSubmitInput } from "../schema/api/signage_work";
import { SIGNAGE_TEMPLATES, SignageTemplateId, SignageValues } from "../schema/signage_template";
import { SignageWork, SignageWorkSchema } from "../schema/signage_work";
import {
  createSignageWork,
  deleteSignageValues,
  getApprovedSignageWorks,
  getSignageValues,
  getSignageWorksBySubmitter,
  updateSignageWork,
  updateSignageWorkValues,
} from "../repositories/firestore";
import { PostStatusConflictError } from "../schema/review";
import { isPublished, toPublishPeriod } from "./PublicRelations";
import { assertSubmitter, RevokeActor, toApproved, toRejected, toRevoked } from "./review";

// 値がテンプレートの形に合わないときに投げる。エンドポイントで400にする
export class InvalidSignageValuesError extends Error {}

export const parseTemplateValues = (templateId: SignageTemplateId, values: SignageValues): SignageValues => {
  const parsed = SIGNAGE_TEMPLATES[templateId].safeParse(values);
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0];
    throw new InvalidSignageValuesError(`${["values", ...path].join(".")}: ${message}`);
  }
  return parsed.data;
};

// 作品を受け付ける。審査を待つpendingで保存するので、承認されるまでサイネージには出ない。
// 投稿した人はアクセストークンから取る。同意した時刻と作った時刻は、サーバーの時刻にする
export const submitSignageWork = async (
  input: SignageWorkSubmitInput,
  user: AuthUser,
  now: Date = new Date(),
): Promise<{ id: string; status: "pending" }> => {
  const period = toPublishPeriod(input.publishFrom, input.publishUntil, now);
  const values = parseTemplateValues(input.templateId, input.values);
  const id = randomUUID();
  const at = Timestamp.fromDate(now);

  //読む側と同じスキーマで確かめてから書く。通らない形で書くと、一覧から外れるだけで気づけないため
  await createSignageWork(SignageWorkSchema.parse({
    id,
    status: "pending",
    templateId: input.templateId,
    title: input.title,
    values,
    ...period,
    createdAt: at,
    submittedBy: { uid: user.uid, email: user.email },
    consent: { version: input.consentVersion, agreedAt: at },
  }));
  return { id, status: "pending" };
};

export const approveSignageWork = async (id: string, reviewer: AuthUser, now: Date = new Date()): Promise<SignageWork> =>
  updateSignageWork(id, current => toApproved("signageWork", current, reviewer, now));

export const rejectSignageWork = async (
  id: string,
  reviewer: AuthUser,
  note?: string,
  now: Date = new Date(),
): Promise<SignageWork> =>
  updateSignageWork(id, current => toRejected("signageWork", current, reviewer, note, now));

export const revokeSignageWork = async (id: string, actor: RevokeActor, now: Date = new Date()): Promise<SignageWork> => {
  const work = await updateSignageWork(id, current => toRevoked("signageWork", current, actor, now));
  //一覧から外れた作品の値は、写しに残ってもサイネージは使わない。消せなくても取り下げは成功にする
  await deleteSignageValues(id).catch(err => console.error(`Failed to delete the values of signageWorks/${id}:`, err));
  return work;
};

// 投稿した本人が、承認された作品の値を変える。審査は通さない。
// 審査中は変えられない。審査する人が見た後に、中身が変わらないようにするため
export const changeSignageValues = async (
  id: string,
  values: SignageValues,
  user: AuthUser,
  now: Date = new Date(),
): Promise<SignageValues> =>
  updateSignageWorkValues(id, { uid: user.uid, email: user.email }, Timestamp.fromDate(now), (current) => {
    assertSubmitter("signageWork", current, user.uid);
    if (current.status !== "approved") throw new PostStatusConflictError("signageWork", current.status);
    return parseTemplateValues(current.templateId, values);
  });

// サイネージが10秒ごとに読む、作品の値。取り下げや掲載の終わった作品が混ざることがあるので、サイネージは一覧にある作品の値だけを使う
export const listSignageValues = async (): Promise<SignageStateDto[]> =>
  Object.entries(await getSignageValues()).map(([id, { values, updatedAt }]) => ({
    id,
    values,
    updatedAt: updatedAt.toDate().toISOString(),
  }));

const toMyDto = (work: SignageWork): MySignageWorkDto => ({
  id: work.id,
  templateId: work.templateId,
  title: work.title,
  values: work.values,
  status: work.status,
  publishFrom: work.publishFrom.toDate().toISOString(),
  publishUntil: work.publishUntil === null ? null : work.publishUntil.toDate().toISOString(),
  createdAt: work.createdAt.toDate().toISOString(),
  //却下の後に取り下げはできないので、理由は却下のときだけ返す
  reviewNote: work.status === "rejected" ? work.reviewNote ?? null : null,
  revokedBy: work.status === "revoked" ? work.revokedBy?.role ?? null : null,
});

// 投稿した人のダッシュボードに出す、自分の作品の一覧。新しい順
export const listMySignageWorks = async (uid: string): Promise<MySignageWorkDto[]> => {
  const works = await getSignageWorksBySubmitter(uid);
  return works
    .sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis())
    .map(toMyDto);
};

// サイネージに出す、掲載中の作品の一覧。古い順(投稿が増えても、前からある作品の順番が変わらない)
export const listPublishedSignageWorks = async (now: Date = new Date()): Promise<SignageWorkDto[]> => {
  const works = await getApprovedSignageWorks();
  return works
    .filter(work => isPublished(work, now))
    .sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis())
    .map(work => ({
      id: work.id,
      templateId: work.templateId,
      title: work.title,
      values: work.values,
      publishUntil: work.publishUntil === null ? null : work.publishUntil.toDate().toISOString(),
    }));
};
