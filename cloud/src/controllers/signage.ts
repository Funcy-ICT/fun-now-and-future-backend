import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import { getCongestionStatus } from "../services/congestion";
import { getCongestionHistoryStatus } from "../services/congestion";
import { listPublishedPrAssets } from "../services/PublicRelations";
import { listPublishedSignageWorks, listSignageValues } from "../services/signage_work";
import { signageAuthMiddleware } from "../middlewares/signage_auth";
import { CongestionHistoryResponseSchema, CongestionResponseSchema, HistoryQuerySchema, LocationQuerySchema, SignageAssetsResponseSchema } from "../schema/api/signage";
import { SignageStateResponseSchema, SignageWorksResponseSchema } from "../schema/api/signage_work";
import { ErrorResponseSchema } from "../schema/api/common";

// exampleはルートごとに書く。エラーは共通のスキーマで、無いとmessageが"string"としか出ないため
const jsonContent = <T,>(schema: T, description: string, example?: unknown) => ({
  content: { "application/json": { schema, ...(example === undefined ? {} : { example }) } },
  description,
});

const getCongestionRoute = createRoute({
  method: "get",
  path: "/getCongestion",
  summary: "指定したlocationの最新の混雑度",
  description: "levelの意味と、levelがnullのときの読み方は、CongestionStatusの各項目の説明を参照",
  request: { query: LocationQuerySchema },
  responses: {
    200: jsonContent(CongestionResponseSchema, "最新の混雑度"),
    400: jsonContent(ErrorResponseSchema, "クエリが不正", { status: "error", message: "Invalid input: expected string, received undefined" }),
    404: jsonContent(ErrorResponseSchema, "該当するデータが無い", { status: "error", message: "No data found" }),
  },
});

const getCongestionHistoryRoute = createRoute({
  method: "get",
  path: "/getCongestionHistory",
  summary: "指定したlocationの混雑度の履歴(新しい順)",
  description: "履歴の各要素にstaleは含まれない。過去のデータに対して、同じ意味を持たないため",
  request: { query: HistoryQuerySchema },
  responses: {
    200: jsonContent(CongestionHistoryResponseSchema, "混雑度の履歴"),
    400: jsonContent(ErrorResponseSchema, "クエリが不正", { status: "error", message: "Too big: expected number to be <=50" }),
    404: jsonContent(ErrorResponseSchema, "該当するデータが無い", { status: "error", message: "No history data found" }),
  },
});

// APIキーの確認はmiddlewareで行う。クエリやボディの検証より先に動くので、キーが無ければ401を返す
const getSignageAssetsRoute = createRoute({
  method: "get",
  path: "/signage/assets",
  summary: "掲載中の広報アセットの一覧",
  description: "掲載期間内のアセットだけを返す(statusがapprovedで、publishFromからpublishUntilまでの間。"
    + "publishUntilがnullなら無期限)。実体は返さず、公開バケット上のURLを返す。"
    + "投稿はPOST /pr-assets(appのサービス)から入るが、承認の手段はまだ無い。"
    + "承認は、非公開のバケットからgcloud storage cpで公開バケットへコピーし、Firestoreのコンソールでstatusをapprovedにする",
  middleware: [signageAuthMiddleware] as const,
  security: [{ ApiKeyAuth: [] }],
  responses: {
    200: jsonContent(SignageAssetsResponseSchema, "掲載中の広報アセット"),
    401: jsonContent(ErrorResponseSchema, "APIキーが無い、または違う", { status: "error", message: "Unauthorized: Invalid or missing API Key" }),
  },
});

const getSignageWorksRoute = createRoute({
  method: "get",
  path: "/signage/works",
  summary: "掲載中のLottieの作品の一覧",
  description: "掲載期間内の作品だけを、投稿の古い順に返す。画像の投稿(/signage/assets)とは別の一覧。"
    + "templateIdが知らないものなら、サイネージはその作品を飛ばす。5分ごとに読む想定。"
    + "サイネージに表示するものしか返さないので、認証は無い",
  responses: {
    200: jsonContent(SignageWorksResponseSchema, "掲載中の作品"),
  },
});

const getSignageStateRoute = createRoute({
  method: "get",
  path: "/signage/state",
  summary: "Lottieの作品の、今の値",
  description: "10秒ごとに読む想定。作品の一覧(/signage/works)のvaluesより、こちらを優先する。"
    + "一度も値を変えていない作品は入らないので、そのときは一覧のvaluesを使う。"
    + "取り下げや掲載の終わった作品が混ざることがあるので、一覧に無いidは使わない。"
    + "サイネージに表示するものしか返さないので、認証は無い",
  responses: {
    200: jsonContent(SignageStateResponseSchema, "今の値"),
  },
});

// swaggerの定義から、リクエストの検証とレスポンスの型が決まる。検証に失敗したときは、これまでと同じ形の400を返す
// hono rpcでルートの型が残るよう、ハンドラーはメソッドチェーンでつなぐ
export const congestionRoute = new OpenAPIHono({
  defaultHook: (result, c) =>
    result.success ? undefined : c.json({ status: "error" as const, message: result.error.issues[0].message }, 400),
})
  .openapi(getCongestionRoute, async (c) => {
    const { location } = c.req.valid("query");

    const status = await getCongestionStatus(location);
    if (status === null) {
      return c.json({
        status: "error" as const,
        message: "No data found",
      }, 404);
    }

    return c.json({
      status: "success" as const,
      data: status,
    }, 200);
  })
  .openapi(getCongestionHistoryRoute, async (c) => {
    const { location, limit } = c.req.valid("query");

    const history = await getCongestionHistoryStatus(location, limit);
    if (history.length === 0) {
      return c.json({
        status: "error" as const,
        message: "No history data found",
      }, 404);
    }

    return c.json({
      status: "success" as const,
      count: history.length,
      data: history,
    }, 200);
  })
  .openapi(getSignageAssetsRoute, async (c) => {
    const assets = await listPublishedPrAssets();
    return c.json({ assets }, 200);
  })
  .openapi(getSignageWorksRoute, async (c) => {
    const works = await listPublishedSignageWorks();
    return c.json({ works }, 200);
  })
  .openapi(getSignageStateRoute, async (c) => {
    const works = await listSignageValues();
    return c.json({ works }, 200);
  });
