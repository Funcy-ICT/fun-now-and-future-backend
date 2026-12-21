import type { ErrorHandler } from "hono";
import { HTTPException } from "hono/http-exception";

export const errorHandler: ErrorHandler = (err, c) => {
	//本文のjsonが壊れているときに、honoが投げる。呼ぶ側の誤りなので、500にしない
	if (err instanceof HTTPException && err.status === 400) {
		return c.json({ status: "error", message: err.message }, 400);
	}
	console.error(`[Error] ${c.req.method} ${c.req.url}:`, err);
	return c.json({
		error: "Internal Server Error",
		message: "予期せぬエラーが発生しました",
	},500);
};
