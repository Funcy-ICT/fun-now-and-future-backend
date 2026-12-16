import { z } from "zod";
import { Timestamp } from "firebase-admin/firestore";
import { SIGNAGE_TEMPLATE_IDS, SignageValuesSchema } from "./signage_template";

// signage_qr_scans。作品のQRコードが読まれた記録。読んだ人が分かるもの(ipアドレス、端末の種類など)は残さない
export const SignageQrScanSchema = z.object({
  workId: z.string().min(1, "workId is required"),
  templateId: z.enum(SIGNAGE_TEMPLATE_IDS),
  // 読まれたときの作品の値。どの表示のときに多く読まれたかを比べる
  values: SignageValuesSchema,
  scannedAt: z.instanceof(Timestamp),
});
export type SignageQrScan = z.infer<typeof SignageQrScanSchema>;
