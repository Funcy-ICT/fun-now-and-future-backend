import { z } from "zod";
import { Timestamp } from "firebase-admin/firestore";

// 審査のある投稿(prAssets、signageWorks)に共通の項目。状態の変え方はservices/review.ts

// pendingは審査中、approvedは承認、rejectedは却下、revokedは取り下げ
export const REVIEW_STATUSES = ["pending", "approved", "rejected", "revoked"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

// 投稿した人と、承認や取り下げをした人。uidはAuth0のsub
export const PersonSchema = z.object({
  uid: z.string().min(1, "uid is required"),
  email: z.email(),
});

export const REVIEWED_POST_FIELDS = {
  id: z.string().min(1, "id is required"),
  status: z.enum(REVIEW_STATUSES),
  publishFrom: z.instanceof(Timestamp),
  publishUntil: z.instanceof(Timestamp).nullable(),
  createdAt: z.instanceof(Timestamp),
  // 投稿した人。uidはAuth0のsub。メールアドレスは連絡先として持つ。サイネージには返さない
  submittedBy: PersonSchema,
  // 同意した掲載許諾の文言の版と、同意した時刻(サーバーの時刻)
  consent: z.object({
    version: z.string().min(1, "consent.version is required"),
    agreedAt: z.instanceof(Timestamp),
  }),
  // 承認か却下をした管理者と時刻。pendingのときは無い。却下の理由は、投稿した人のダッシュボードに出す
  reviewedBy: PersonSchema.optional(),
  reviewedAt: z.instanceof(Timestamp).optional(),
  reviewNote: z.string().optional(),
  // 取り下げた人と時刻。投稿した本人(submitter)と管理者(admin)のどちらも取り下げられる
  revokedBy: PersonSchema.extend({ role: z.enum(["submitter", "admin"]) }).optional(),
  revokedAt: z.instanceof(Timestamp).optional(),
};

const ReviewedPostSchema = z.object(REVIEWED_POST_FIELDS);
export type ReviewedPost = z.infer<typeof ReviewedPostSchema>;

// 承認や取り下げで、投稿が無いときに投げる。ほかの人の投稿を、本人として取り下げようとしたときも投げる(あることを知らせないため)
export class PostNotFoundError extends Error {}

// 承認や取り下げで、今の状態からは変えられないときに投げる(承認済みの承認、却下済みの取り下げなど)
export class PostStatusConflictError extends Error {
  constructor(kind: PostKind, public readonly status: ReviewStatus) {
    super(`${kind} status is ${status}`);
  }
}

// エラーの文に出す、投稿の種類
export type PostKind = "prAsset" | "signageWork";
