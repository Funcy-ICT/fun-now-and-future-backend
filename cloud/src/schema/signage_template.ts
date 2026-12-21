import { z } from "zod";

// Lottieのテンプレートと、テンプレートごとの値の形(ADR 0021)。
// アニメーションのファイルはサイネージのコードにあり、ここには持たない。テンプレートを足すときは、サイネージとここの両方に足す。
// 値は、審査を通さずに変えられる。自由な文字列を入れると、審査していない文がサイネージに出るので、数、真偽、選択肢だけにする

// 協力者の募集。値の種類と選択肢は、デザインが決まるまでの仮
const RecruitValuesSchema = z.strictObject({
  // falseなら、掲載期間内でもサイネージに出さない
  visible: z.boolean(),
  // その時間帯に集まった記録の、目標に対する割合。1でお祝いのアニメーションを出す
  progress: z.number().min(0).max(1),
  // 出す文。足りない、もう少し、集まった、食堂が閉まっている、データが取れていない
  message: z.enum(["needed", "almost", "completed", "closed", "unavailable"]),
});

export const SIGNAGE_TEMPLATES = {
  recruit: RecruitValuesSchema,
};

export type SignageTemplateId = keyof typeof SIGNAGE_TEMPLATES;
export const SIGNAGE_TEMPLATE_IDS = Object.keys(SIGNAGE_TEMPLATES) as [SignageTemplateId, ...SignageTemplateId[]];

// 値の形はテンプレートごとに違うので、保存と通信では共通のこの形で扱い、中身はテンプレートのスキーマで確かめる
export const SignageValuesSchema = z.record(z.string(), z.union([z.number(), z.boolean(), z.string()]));
export type SignageValues = z.infer<typeof SignageValuesSchema>;
