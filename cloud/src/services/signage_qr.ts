import { Timestamp } from "firebase-admin/firestore";
import { getQrDestination } from "../lib/qr_destination";
import { getSignageWork, saveSignageQrScan } from "../repositories/firestore";
import { isPublished } from "./PublicRelations";

// 作品のQRコードの飛び先を返す。掲載中でないか、飛び先が決まっていなければnull。
// recordがtrueなら、読まれた記録を残す
export const openSignageQr = async (id: string, record: boolean, now: Date = new Date()): Promise<string | null> => {
  const work = await getSignageWork(id);
  if (work === null || !isPublished(work, now)) return null;

  const url = getQrDestination(work.templateId);
  if (url === null) {
    console.error(`The QR destination of the template ${work.templateId} is not set`);
    return null;
  }
  if (record) {
    //記録に失敗しても、読んだ人はページに進めるようにする
    await saveSignageQrScan({
      workId: work.id,
      templateId: work.templateId,
      values: work.values,
      scannedAt: Timestamp.fromDate(now),
    }).catch(err => console.error(`Failed to save the QR scan of signageWorks/${id}:`, err));
  }
  return url;
};
