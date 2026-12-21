import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AuthVariables, userAuthMiddleware } from "../middlewares/user_auth";
import { ErrorResponseSchema } from "../schema/api/common";
import {
  MySignageWorksResponseSchema,
  SignageValuesChangedResponseSchema,
  SignageValuesInputSchema,
  SignageWorkIdParamSchema,
  SignageWorkSubmitInputSchema,
  SignageWorkSubmitResponseSchema,
  WithdrawSignageWorkResponseSchema,
} from "../schema/api/signage_work";
import { PostNotFoundError, PostStatusConflictError } from "../schema/review";
import { PublishPeriodEndedError } from "../services/PublicRelations";
import { changeSignageValues, InvalidSignageValuesError, listMySignageWorks, revokeSignageWork, submitSignageWork } from "../services/signage_work";

// exampleはルートごとに書く。エラーは共通のスキーマで、無いとmessageが"string"としか出ないため
const jsonContent = <T,>(schema: T, description: string, example?: unknown) => ({
  content: { "application/json": { schema, ...(example === undefined ? {} : { example }) } },
  description,
});

const unauthorized = jsonContent(ErrorResponseSchema, "アクセストークンが無い、または違う", {
  status: "error",
  message: "Unauthorized: Invalid or missing access token",
});
const tooLarge = jsonContent(ErrorResponseSchema, "本文が大きすぎる", { status: "error", message: "Payload Too Large" });

// 題名と値だけなので、小さくてよい
const smallBodyLimit = bodyLimit({
  maxSize: 16 * 1024,
  onError: (c) => c.json({ status: "error" as const, message: "Payload Too Large" }, 413),
});

type AuthMiddleware = MiddlewareHandler<{ Variables: AuthVariables }>;

// Lottieの作品を投稿する人向けのルート。テストで手元の鍵を使えるよう、認証のミドルウェアを引数にする
export const createSignageWorkRoute = (auth: AuthMiddleware) => {
  const submitRoute = createRoute({
    method: "post",
    path: "/signage-works",
    summary: "Lottieの作品を投稿する",
    description: "テンプレートを選び、題名と値を付けて投稿する。Lottieのファイルは受け取らない。"
      + "投稿は審査待ち(pending)で入り、承認されるまでサイネージには出ない。"
      + "投稿した人はアクセストークンから取るので、本文には入れない(知らない項目があれば400)",
    middleware: [auth, smallBodyLimit] as const,
    security: [{ BearerAuth: [] }],
    request: {
      body: { content: { "application/json": { schema: SignageWorkSubmitInputSchema } }, required: true },
    },
    responses: {
      201: jsonContent(SignageWorkSubmitResponseSchema, "受け付けた(審査待ち)"),
      400: jsonContent(ErrorResponseSchema, "本文が不正、値がテンプレートに合わない、または掲載の終わりが今日より前", {
        status: "error",
        message: "values.progress: Too big: expected number to be <=1",
      }),
      401: unauthorized,
      413: tooLarge,
    },
  });

  const listMineRoute = createRoute({
    method: "get",
    path: "/signage-works/mine",
    summary: "自分のLottieの作品の一覧(新しい順)",
    description: "投稿した人のダッシュボードに出す。審査の状態と、却下の理由、今の値を返す",
    middleware: [auth] as const,
    security: [{ BearerAuth: [] }],
    responses: {
      200: jsonContent(MySignageWorksResponseSchema, "自分の作品"),
      401: unauthorized,
    },
  });

  const withdrawRoute = createRoute({
    method: "post",
    path: "/signage-works/{id}/withdraw",
    summary: "自分のLottieの作品を取り下げる",
    description: "審査中か承認済みの自分の作品を取り下げる。承認済みなら、サイネージから外れる。"
      + "ほかの人の作品は、あることを知らせないよう404にする",
    middleware: [auth] as const,
    security: [{ BearerAuth: [] }],
    request: { params: SignageWorkIdParamSchema },
    responses: {
      200: jsonContent(WithdrawSignageWorkResponseSchema, "取り下げた"),
      401: unauthorized,
      404: jsonContent(ErrorResponseSchema, "自分の作品に無い", { status: "error", message: "Not found" }),
      409: jsonContent(ErrorResponseSchema, "却下済みか取り下げ済みで、取り下げられない", {
        status: "error",
        message: "signageWork status is rejected",
      }),
    },
  });

  const changeValuesRoute = createRoute({
    method: "post",
    path: "/signage-works/{id}/values",
    summary: "自分のLottieの作品の値を変える",
    description: "承認された自分の作品の値を入れ替える。審査は通さず、10秒ほどでサイネージに出る。"
      + "一部だけではなく、全部の値を送る。変えるたびに履歴が残る(今と同じ値なら残さない)。"
      + "審査中は、審査した内容と変わらないよう409にする",
    middleware: [auth, smallBodyLimit] as const,
    security: [{ BearerAuth: [] }],
    request: {
      params: SignageWorkIdParamSchema,
      body: { content: { "application/json": { schema: SignageValuesInputSchema } }, required: true },
    },
    responses: {
      200: jsonContent(SignageValuesChangedResponseSchema, "変えた"),
      400: jsonContent(ErrorResponseSchema, "値がテンプレートに合わない", {
        status: "error",
        message: "values.progress: Too big: expected number to be <=1",
      }),
      401: unauthorized,
      404: jsonContent(ErrorResponseSchema, "自分の作品に無い", { status: "error", message: "Not found" }),
      409: jsonContent(ErrorResponseSchema, "承認されていないので、変えられない", {
        status: "error",
        message: "signageWork status is pending",
      }),
      413: tooLarge,
    },
  });

  // 検証に失敗したときは、ほかのルートと同じ形の400を返す
  return new OpenAPIHono<{ Variables: AuthVariables }>({
    defaultHook: (result, c) =>
      result.success ? undefined : c.json({ status: "error" as const, message: result.error.issues[0].message }, 400),
  })
    .openapi(submitRoute, async (c) => {
      try {
        const result = await submitSignageWork(c.req.valid("json"), c.get("user"));
        return c.json(result, 201);
      } catch (err) {
        if (err instanceof PublishPeriodEndedError || err instanceof InvalidSignageValuesError) {
          return c.json({ status: "error" as const, message: err.message }, 400);
        }
        throw err;
      }
    })
    .openapi(listMineRoute, async (c) => {
      const works = await listMySignageWorks(c.get("user").uid);
      return c.json({ works }, 200);
    })
    .openapi(withdrawRoute, async (c) => {
      const { id } = c.req.valid("param");
      try {
        await revokeSignageWork(id, { user: c.get("user"), role: "submitter" });
        return c.json({ id, status: "revoked" as const }, 200);
      } catch (err) {
        if (err instanceof PostNotFoundError) {
          return c.json({ status: "error" as const, message: "Not found" }, 404);
        }
        if (err instanceof PostStatusConflictError) {
          return c.json({ status: "error" as const, message: err.message }, 409);
        }
        throw err;
      }
    })
    .openapi(changeValuesRoute, async (c) => {
      const { id } = c.req.valid("param");
      try {
        const values = await changeSignageValues(id, c.req.valid("json").values, c.get("user"));
        return c.json({ id, values }, 200);
      } catch (err) {
        if (err instanceof InvalidSignageValuesError) {
          return c.json({ status: "error" as const, message: err.message }, 400);
        }
        if (err instanceof PostNotFoundError) {
          return c.json({ status: "error" as const, message: "Not found" }, 404);
        }
        if (err instanceof PostStatusConflictError) {
          return c.json({ status: "error" as const, message: err.message }, 409);
        }
        throw err;
      }
    });
};

export const signageWorkRoute = createSignageWorkRoute(userAuthMiddleware);
