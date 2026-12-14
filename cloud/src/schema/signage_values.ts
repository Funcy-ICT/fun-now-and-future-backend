import { z } from "zod";
import { Timestamp } from "firebase-admin/firestore";
import { PersonSchema } from "./review";
import { SIGNAGE_TEMPLATE_IDS, SignageValuesSchema } from "./signage_template";

// status/signage_values。全作品の値の写し(作品のid → 値)。サイネージが10秒ごとに読むので、1回の読み取りで済むよう1つにまとめる。
// 値の正はsignageWorksのvalues。一度も値を変えていない作品は、ここには無い
export const SignageValuesEntrySchema = z.object({
  values: SignageValuesSchema,
  updatedAt: z.instanceof(Timestamp),
});
export type SignageValuesEntry = z.infer<typeof SignageValuesEntrySchema>;

// 1件が壊れていても、ほかの作品の値は返せるよう、中身は1件ずつ確かめる。
// 値を変えた作品がまだ無いときに取り下げると、worksの無いドキュメントができるので、無ければ空にする
export const SignageValuesDocSchema = z.object({ works: z.record(z.string(), z.unknown()).default({}) });

// signage_value_history。値を変えた記録。どの表示のときにQRが多く読まれたかを、後から比べるために残す
export const SignageValueChangeSchema = z.object({
  workId: z.string().min(1, "workId is required"),
  templateId: z.enum(SIGNAGE_TEMPLATE_IDS),
  before: SignageValuesSchema,
  after: SignageValuesSchema,
  changedBy: PersonSchema,
  changedAt: z.instanceof(Timestamp),
});
