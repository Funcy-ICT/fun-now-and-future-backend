import { Timestamp } from "firebase-admin/firestore";
import { AuthUser } from "../schema/api/auth";
import { PostKind, PostNotFoundError, PostStatusConflictError, ReviewedPost } from "../schema/review";

// 審査のある投稿の、状態の変え方。変えられなければ例外を投げ、変えるならFirestoreに書く項目を返す。
// 読んだ後に別の操作で変わっていても上書きしないよう、トランザクションの中で呼ぶ

export type RevokeActor = { user: AuthUser; role: "submitter" | "admin" };

const person = (user: AuthUser) => ({ uid: user.uid, email: user.email });

export const toApproved = (kind: PostKind, current: ReviewedPost, reviewer: AuthUser, now: Date) => {
  if (current.status !== "pending") throw new PostStatusConflictError(kind, current.status);
  return { status: "approved" as const, reviewedBy: person(reviewer), reviewedAt: Timestamp.fromDate(now) };
};

export const toRejected = (
  kind: PostKind,
  current: ReviewedPost,
  reviewer: AuthUser,
  note: string | undefined,
  now: Date,
) => {
  if (current.status !== "pending") throw new PostStatusConflictError(kind, current.status);
  return {
    status: "rejected" as const,
    reviewedBy: person(reviewer),
    reviewedAt: Timestamp.fromDate(now),
    //firestoreはundefinedの項目を書けないので、理由が無ければ項目ごと書かない
    ...(note === undefined ? {} : { reviewNote: note }),
  };
};

// 本人のものかを確かめる。状態より先に呼ぶ。ほかの人の投稿の状態を、409で知らせないため
export const assertSubmitter = (kind: PostKind, current: ReviewedPost, uid: string): void => {
  if (current.submittedBy.uid !== uid) {
    throw new PostNotFoundError(`${kind} ${current.id} is submitted by another user`);
  }
};

// 投稿した本人と管理者のどちらもできる。審査中か承認済みのものだけ
export const toRevoked = (kind: PostKind, current: ReviewedPost, actor: RevokeActor, now: Date) => {
  if (actor.role === "submitter") assertSubmitter(kind, current, actor.user.uid);
  if (current.status !== "pending" && current.status !== "approved") {
    throw new PostStatusConflictError(kind, current.status);
  }
  return {
    status: "revoked" as const,
    revokedBy: { ...person(actor.user), role: actor.role },
    revokedAt: Timestamp.fromDate(now),
  };
};
