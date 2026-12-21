// .openapi() で swagger に出す名前を付けるため、z は @hono/zod-openapi から読む(zod を拡張した同じもの)
import { z } from "@hono/zod-openapi";
import { CONSENT_VERSION } from "../pr_asset";
import { REVIEW_STATUSES } from "../review";
import { SIGNAGE_TEMPLATE_IDS } from "../signage_template";

// 仮。サイネージの表示に収まるかで、フロントと決める
export const SIGNAGE_WORK_TITLE_MAX_LENGTH = 30;

const EXAMPLE_ID = "550e8400-e29b-41d4-a716-446655440000";

const TemplateIdDtoSchema = z.enum(SIGNAGE_TEMPLATE_IDS).openapi({
  description: "Lottieのテンプレート。アニメーションのファイルは、サイネージのコードにある",
  example: "recruit",
});

export const SignageValuesDtoSchema = z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])).openapi({
  description: "テンプレートに渡す値。項目はテンプレートごとに決まっていて、過不足があれば400。"
    + "recruit(協力者の募集)は、visible(出すか)、progress(目標に対する割合。0から1)、"
    + "message(出す文。needed, almost, completed, closed, unavailableのどれか)",
  example: { visible: true, progress: 0.4, message: "needed" },
});

// POST /signage-works で受け取る形。
// 投稿した人はアクセストークンから取る。本文に混ぜて送られても通さないよう、知らない項目は弾く
export const SignageWorkSubmitInputSchema = z.strictObject({
  templateId: TemplateIdDtoSchema,
  title: z.string().trim()
    .min(1, "title is required")
    .max(SIGNAGE_WORK_TITLE_MAX_LENGTH, `title must be ${SIGNAGE_WORK_TITLE_MAX_LENGTH} characters or fewer`)
    .openapi({ description: `題名。前後の空白を除いて1〜${SIGNAGE_WORK_TITLE_MAX_LENGTH}字`, example: "実験の協力者を募集しています" }),
  values: SignageValuesDtoSchema,
  publishFrom: z.iso.date("publishFrom must be YYYY-MM-DD").openapi({
    description: "掲載の開始日(日本時間)。その日の0:00から出る。今日より前の日付でもよい",
    example: "2027-01-15",
  }),
  publishUntil: z.iso.date("publishUntil must be YYYY-MM-DD").optional().openapi({
    description: "掲載の終了日(日本時間)。その日の23:59:59まで出る。省略すると無期限。今日より前の日付は400",
    example: "2027-02-15",
  }),
  consentVersion: z.literal(CONSENT_VERSION, "consentVersion is outdated. reload the page").openapi({
    description: "画面に出した掲載許諾の文言の版。今の版と違えば400(古い画面からの投稿を弾く)",
    example: CONSENT_VERSION,
  }),
}).refine(
  input => input.publishUntil === undefined || input.publishUntil >= input.publishFrom,
  { message: "publishUntil must not be before publishFrom", path: ["publishUntil"] },
).openapi("SignageWorkSubmitInput");
export type SignageWorkSubmitInput = z.infer<typeof SignageWorkSubmitInputSchema>;

// POST /signage-works のレスポンス(201)。審査を待つので、statusはいつもpending
export const SignageWorkSubmitResponseSchema = z.object({
  id: z.uuid().openapi({ example: EXAMPLE_ID }),
  status: z.literal("pending").openapi({ description: "審査待ち。承認されるまでサイネージには出ない" }),
}).openapi("SignageWorkSubmitResponse");

// GET /signage-works/mine の1件。承認した人のメールアドレスは返さない
export const MySignageWorkDtoSchema = z.object({
  id: z.string().openapi({ example: EXAMPLE_ID }),
  templateId: TemplateIdDtoSchema,
  title: z.string().openapi({ example: "実験の協力者を募集しています" }),
  values: SignageValuesDtoSchema,
  status: z.enum(REVIEW_STATUSES).openapi({
    description: "pendingは審査中、approvedは承認(掲載期間内ならサイネージに出る)、rejectedは却下、revokedは取り下げ",
    example: "pending",
  }),
  publishFrom: z.iso.datetime().openapi({ description: "掲載の開始日時", example: "2027-01-14T15:00:00.000Z" }),
  publishUntil: z.iso.datetime().nullable().openapi({
    description: "掲載の終了日時。nullなら無期限",
    example: "2027-02-15T14:59:59.000Z",
  }),
  createdAt: z.iso.datetime().openapi({ description: "投稿した日時", example: "2027-01-10T03:00:00.000Z" }),
  reviewNote: z.string().nullable().openapi({ description: "却下の理由。却下でなければnull", example: null }),
  revokedBy: z.enum(["submitter", "admin"]).nullable().openapi({
    description: "取り下げた人。submitterは本人、adminは管理者。取り下げでなければnull",
    example: null,
  }),
}).openapi("MySignageWork");
export type MySignageWorkDto = z.infer<typeof MySignageWorkDtoSchema>;

// GET /signage-works/mine のレスポンス(200)。新しい順
export const MySignageWorksResponseSchema = z.object({
  works: z.array(MySignageWorkDtoSchema),
}).openapi("MySignageWorksResponse");

// /signage-works/{id}/... のパス
export const SignageWorkIdParamSchema = z.object({
  id: z.string().min(1, "id is required").openapi({ param: { name: "id", in: "path" }, example: EXAMPLE_ID }),
});

// POST /signage-works/{id}/withdraw のレスポンス(200)
export const WithdrawSignageWorkResponseSchema = z.object({
  id: z.string().openapi({ example: EXAMPLE_ID }),
  status: z.literal("revoked"),
}).openapi("WithdrawSignageWorkResponse");

// GET /signage/works の1件。サイネージに出すものだけを返す。投稿した人は返さない
export const SignageWorkDtoSchema = z.object({
  id: z.string().openapi({ example: EXAMPLE_ID }),
  templateId: TemplateIdDtoSchema,
  title: z.string().openapi({ example: "実験の協力者を募集しています" }),
  values: SignageValuesDtoSchema,
  publishUntil: z.iso.datetime().nullable().openapi({
    description: "掲載の終了日時。nullなら無期限",
    example: "2027-02-15T14:59:59.000Z",
  }),
}).openapi("SignageWork");
export type SignageWorkDto = z.infer<typeof SignageWorkDtoSchema>;

// GET /signage/works のレスポンス(200)
export const SignageWorksResponseSchema = z.object({
  works: z.array(SignageWorkDtoSchema),
}).openapi("SignageWorksResponse");

// POST /signage-works/{id}/values で受け取る形。一部だけではなく、全部の値を送る
export const SignageValuesInputSchema = z.strictObject({
  values: SignageValuesDtoSchema,
}).openapi("SignageValuesInput");

// POST /signage-works/{id}/values のレスポンス(200)
export const SignageValuesChangedResponseSchema = z.object({
  id: z.string().openapi({ example: EXAMPLE_ID }),
  values: SignageValuesDtoSchema,
}).openapi("SignageValuesChangedResponse");

// GET /signage/state の1件
export const SignageStateDtoSchema = z.object({
  id: z.string().openapi({ description: "作品のid。/signage/worksに無いidなら使わない", example: EXAMPLE_ID }),
  values: SignageValuesDtoSchema,
  updatedAt: z.iso.datetime().openapi({ description: "値を変えた日時", example: "2027-01-20T03:00:00.000Z" }),
}).openapi("SignageState");
export type SignageStateDto = z.infer<typeof SignageStateDtoSchema>;

// GET /signage/state のレスポンス(200)
export const SignageStateResponseSchema = z.object({
  works: z.array(SignageStateDtoSchema),
}).openapi("SignageStateResponse");
