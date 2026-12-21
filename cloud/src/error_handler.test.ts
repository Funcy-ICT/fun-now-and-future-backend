import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { errorHandler } from "./middlewares/error_handler";

describe("errorHandler", () => {
    test("未キャッチの例外発生時に500と統一フォーマットのレスポンスを返す", async () => {
        const testApp = new Hono();
        testApp.onError(errorHandler);
        testApp.get("/test-error", () => {
            throw new Error("意図的なエラー");
        });

        const res = await testApp.request("/test-error");

        expect(res.status).toBe(500);

        const json = await res.json();
        expect(json).toEqual({
            error: "Internal Server Error",
            message: "予期せぬエラーが発生しました",
        });
    });

    test("壊れたjsonなど、呼ぶ側の誤りは400で返す", async () => {
        const testApp = new Hono();
        testApp.onError(errorHandler);
        testApp.get("/test-bad-request", () => {
            throw new HTTPException(400, { message: "Malformed JSON in request body" });
        });

        const res = await testApp.request("/test-bad-request");

        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ status: "error", message: "Malformed JSON in request body" });
    });
});
