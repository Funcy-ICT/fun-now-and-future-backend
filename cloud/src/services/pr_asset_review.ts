import { AuthUser } from "../schema/api/auth";
import { PrAsset } from "../schema/pr_asset";
import { PostNotFoundError, PostStatusConflictError } from "../schema/review";
import { getPrAsset, updatePrAsset } from "../repositories/firestore";
import { copyPrAssetFileToPublic, deletePublicPrAssetFile } from "../repositories/storage";
import { RevokeActor, toApproved, toRejected, toRevoked } from "./review";

// 承認する。画像を公開バケットへコピーしてから、statusをapprovedにする。
// 先にstatusを書くと、コピーが終わるまで、サイネージに画像の無いアセットが出るため
export const approvePrAsset = async (id: string, reviewer: AuthUser, now: Date = new Date()): Promise<PrAsset> => {
  const asset = await getPrAsset(id);
  if (asset === null) throw new PostNotFoundError(`prAssets/${id} is not found`);
  if (asset.status !== "pending") throw new PostStatusConflictError("prAsset", asset.status);

  await copyPrAssetFileToPublic(id);
  try {
    return await updatePrAsset(id, current => toApproved("prAsset", current, reviewer, now));
  } catch (err) {
    //コピーの間に取り下げや却下をされていたら、公開したファイルを消す。
    //別の承認が先に通っていたときは、そちらが使うファイルなので消さない
    const approvedByOther = err instanceof PostStatusConflictError && err.status === "approved";
    if ((err instanceof PostStatusConflictError || err instanceof PostNotFoundError) && !approvedByOther) {
      await deletePublicPrAssetFile(id);
    }
    throw err;
  }
};

// 却下する。公開バケットには置かない。理由は、投稿した人のダッシュボードに出す
export const rejectPrAsset = async (
  id: string,
  reviewer: AuthUser,
  note?: string,
  now: Date = new Date(),
): Promise<PrAsset> =>
  updatePrAsset(id, current => toRejected("prAsset", current, reviewer, note, now));

// 公開バケットの画像を消す。失敗したらログに残してから投げる。
// 一時的なエラーはライブラリがやり直すので、ここまで来るのは権限の不足など、押し直しでは直らない原因が多いため
const deletePublicFileOrLog = async (id: string): Promise<void> => {
  try {
    await deletePublicPrAssetFile(id);
  } catch (err) {
    console.error(`Failed to delete the public file of prAssets/${id}:`, err);
    throw err;
  }
};

// 取り下げる。投稿した本人と管理者のどちらもできる。審査中か承認済みのものだけ。
// statusを書いてから、公開バケットの画像を消す。逆にすると、消した後に書き込みに失敗したとき、画像の無いアセットが一覧に出るため
export const revokePrAsset = async (id: string, actor: RevokeActor, now: Date = new Date()): Promise<PrAsset> => {
  let asset: PrAsset;
  try {
    asset = await updatePrAsset(id, current => toRevoked("prAsset", current, actor, now));
  } catch (err) {
    //取り下げ済みなら、画像の削除だけやり直す。前に削除に失敗していると、statusはrevokedのまま、直リンクで画像が読めるため。
    //本人の確認は状態より先に済んでいるので、ここに来るのは本人か管理者だけ。revokedByとrevokedAtは、最初に取り下げたときのまま書き換えない
    if (!(err instanceof PostStatusConflictError && err.status === "revoked")) throw err;
    await deletePublicFileOrLog(id);
    const current = await getPrAsset(id);
    if (current === null) throw new PostNotFoundError(`prAssets/${id} is not found`);
    return current;
  }
  await deletePublicFileOrLog(id);
  return asset;
};
