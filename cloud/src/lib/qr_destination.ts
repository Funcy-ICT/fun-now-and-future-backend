import { SignageTemplateId } from "../schema/signage_template";

// 作品のQRコードの飛び先。投稿した人には決めさせず、テンプレートごとに環境変数で決める(知らないサイトへ転送しないため)
const ENV_NAMES: Record<SignageTemplateId, string> = {
  recruit: "SIGNAGE_RECRUIT_URL",
};

// 未設定ならnull(飛び先のページを作る前でもデプロイできる)。httpsのurlでなければ例外を投げる
export const getQrDestination = (templateId: SignageTemplateId): string | null => {
  const name = ENV_NAMES[templateId];
  const url = process.env[name];
  if (!url) return null;
  if (!URL.canParse(url) || new URL(url).protocol !== "https:") {
    throw new Error(`${name} must be an https url`);
  }
  return url;
};
