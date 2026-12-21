import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import { ErrorResponseSchema } from "../schema/api/common";
import { SignageWorkIdParamSchema } from "../schema/api/signage_work";
import { openSignageQr } from "../services/signage_qr";

const openQrRoute = createRoute({
  method: "get",
  path: "/qr/{id}",
  summary: "Lottieの作品のQRコードの飛び先へ転送する",
  description: "サイネージのQRコードに入れるurl。読まれた時刻と、そのときの作品の値を記録してから転送する。"
    + "飛び先は、作品のテンプレートごとに決まっている。読んだ人が分かるものは記録しない",
  request: { params: SignageWorkIdParamSchema },
  responses: {
    302: { description: "決まったページへ転送する" },
    404: {
      content: { "application/json": { schema: ErrorResponseSchema, example: { status: "error", message: "Not found" } } },
      description: "掲載中の作品に無いか、飛び先が決まっていない",
    },
  },
});

export const signageQrRoute = new OpenAPIHono()
  .openapi(openQrRoute, async (c) => {
    //HEADは、リンクの確認などで人が開かなくても届くので、数えない
    const url = await openSignageQr(c.req.valid("param").id, c.req.method === "GET");
    if (url === null) {
      return c.json({ status: "error" as const, message: "Not found" }, 404);
    }
    //ブラウザが転送を覚えると、2回目から数えられないので、保存させない
    c.header("Cache-Control", "no-store");
    return c.redirect(url, 302);
  });
