import { createApp } from "./app";
import { ErrorResponseSchema } from "./schema/api/common";

const getDoc = async (role: "all" | "ingest" | "worker" | "app") => {
	const res = await createApp(role).request("/doc");
	return { status: res.status, doc: res.status === 200 ? await res.json() : null };
};

describe("swagger", () => {
	test("公開するルートだけが、/docに載る", async () => {
		const { status, doc } = await getDoc("ingest");
		expect(status).toBe(200);
		expect(Object.keys(doc.paths).sort()).toEqual([
			"/getCongestion",
			"/getCongestionHistory",
			"/health",
			"/receiveSensorData",
			"/signage/assets",
			"/signage/state",
			"/signage/works",
		]);
	});

	test("内部用のルートは、/docに載らない", async () => {
		const { doc } = await getDoc("all");
		for (const path of ["/aggregate", "/pubsub/scan-events", "/internal/batch/calc-max-device"]) {
			expect(doc.paths[path]).toBeUndefined();
		}
	});

	test("workerには、/docも/uiも無い", async () => {
		expect((await getDoc("worker")).status).toBe(404);
		expect((await createApp("worker").request("/ui")).status).toBe(404);
	});

	test("appの/docには、受信とサイネージのルートが載らない", async () => {
		const { status, doc } = await getDoc("app");
		expect(status).toBe(200);
		expect(Object.keys(doc.paths).sort()).toEqual([
			"/health",
			"/pr-assets",
			"/pr-assets/mine",
			"/pr-assets/{id}/withdraw",
			"/qr/{id}",
			"/signage-works",
			"/signage-works/mine",
			"/signage-works/{id}/values",
			"/signage-works/{id}/withdraw",
		]);
		expect(doc.info.description).toBe("投稿画面と管理画面向けのエンドポイント");
	});

	test("appの/docには、Bearerの認証の方式があり、APIキーの方式は無い", async () => {
		const { doc } = await getDoc("app");
		expect(doc.components.securitySchemes.BearerAuth).toEqual({ type: "http", scheme: "bearer", bearerFormat: "JWT" });
		expect(doc.components.securitySchemes.ApiKeyAuth).toBeUndefined();
	});

	test("ingestの/docには、Bearerの認証の方式が無い", async () => {
		const { doc } = await getDoc("ingest");
		expect(doc.components.securitySchemes.BearerAuth).toBeUndefined();
	});

	test("/uiはswagger uiのHTMLを返す", async () => {
		const res = await createApp("ingest").request("/ui");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/html");
	});

	test("APIキーが要るルートに、認証の方式が付いている", async () => {
		const { doc } = await getDoc("ingest");
		expect(doc.components.securitySchemes.ApiKeyAuth).toEqual({ type: "apiKey", in: "header", name: "x-api-key" });
		expect(doc.paths["/signage/assets"].get.security).toEqual([{ ApiKeyAuth: [] }]);
		expect(doc.paths["/receiveSensorData"].post.security).toEqual([{ ApiKeyAuth: [] }]);
	});
});

describe("説明", () => {
	//READMEから移した説明。消えると、/uiを見ても意味が分からなくなる
	test("ルートに、処理の流れの説明がある", async () => {
		const { doc } = await getDoc("ingest");
		expect(doc.paths["/receiveSensorData"].post.description).toContain("同じsendIdで再送");
		expect(doc.paths["/signage/assets"].get.description).toContain("掲載期間内");
	});

	test("levelとstaleに、nullのときの読み方の説明がある", async () => {
		const { doc } = await getDoc("ingest");
		const status = doc.components.schemas.CongestionStatus.properties;
		expect(status.level.description).toContain("staleで区別する");
		expect(status.stale.description).toContain("15分");
	});

	test("リクエストのボディに、例が付いている", async () => {
		const { doc } = await getDoc("ingest");
		const body = doc.paths["/receiveSensorData"].post.requestBody.content["application/json"].schema;
		expect(body.properties.nodeId.example).toBe("esp32_cafeteria_01");
	});

	test("devicesの例に、parsedとrawの両方がある", async () => {
		const { doc } = await getDoc("ingest");
		const body = doc.paths["/receiveSensorData"].post.requestBody.content["application/json"].schema;
		expect(body.properties.devices.example.map((d: { format: string }) => d.format)).toEqual(["parsed", "raw"]);
		expect(Object.keys(doc.components.schemas)).toEqual(expect.arrayContaining(["ParsedDevice", "RawDevice"]));
	});

	test("400の例が、実際に返るメッセージと同じ", async () => {
		const { doc } = await getDoc("ingest");
		const app = createApp("ingest");
		for (const [path, url] of [["/getCongestion", "/getCongestion"], ["/getCongestionHistory", "/getCongestionHistory?location=cafeteria&limit=51"]]) {
			const example = doc.paths[path].get.responses["400"].content["application/json"].example;
			expect(await (await app.request(url)).json()).toEqual(example);
		}
	});
});

describe("クエリの検証", () => {
	test("locationが無ければ、これまでと同じ形の400を返す", async () => {
		const res = await createApp("ingest").request("/getCongestion");
		expect(res.status).toBe(400);
		expect(ErrorResponseSchema.safeParse(await res.json()).success).toBe(true);
	});

	test("limitが上限を超えていれば、400を返す", async () => {
		const res = await createApp("ingest").request("/getCongestionHistory?location=cafeteria&limit=51");
		expect(res.status).toBe(400);
		expect(ErrorResponseSchema.safeParse(await res.json()).success).toBe(true);
	});
});
