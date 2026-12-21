import { OpenAPIHono } from "@hono/zod-openapi";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { createApp } from "./app";
import { createSignageWorkRoute } from "./controllers/signage_work";
import { errorHandler } from "./middlewares/error_handler";
import { MySignageWorksResponseSchema, SignageWorksResponseSchema, SignageWorkSubmitResponseSchema } from "./schema/api/signage_work";
import { CONSENT_VERSION } from "./schema/pr_asset";
import { PostStatusConflictError } from "./schema/review";
import { SignageWorkSchema } from "./schema/signage_work";
import { approveSignageWork, listPublishedSignageWorks, rejectSignageWork, revokeSignageWork } from "./services/signage_work";
import { createTestAuth } from "./testing/auth";

const POSTER = "google-oauth2|work-poster";
const OTHER = "google-oauth2|work-other";
const admin = { uid: "google-oauth2|work-admin", email: "admin@fun.ac.jp", permissions: [] };

const values = { visible: true, progress: 0.4, message: "needed" };
const body = {
	templateId: "recruit",
	title: "実験の協力者を募集しています",
	values,
	publishFrom: "2026-01-01",
	consentVersion: CONSENT_VERSION,
};

let app: OpenAPIHono;
let posterToken: string;
let otherToken: string;
const ids: string[] = [];

const docOf = (id: string) => getFirestore().collection("signageWorks").doc(id);
const at = (iso: string) => Timestamp.fromDate(new Date(iso));

const seed = async (id: string, extra: Record<string, unknown> = {}) => {
	ids.push(id);
	await docOf(id).set({
		id,
		status: "pending",
		templateId: "recruit",
		title: `作品 ${id}`,
		values,
		publishFrom: at("2026-01-01T00:00:00Z"),
		publishUntil: null,
		createdAt: at("2026-01-01T00:00:00Z"),
		submittedBy: { uid: POSTER, email: "poster@fun.ac.jp" },
		consent: { version: CONSENT_VERSION, agreedAt: at("2026-01-01T00:00:00Z") },
		...extra,
	});
};

const post = (path: string, token?: string, json?: unknown) =>
	app.request(path, {
		method: "POST",
		headers: { ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }), "Content-Type": "application/json" },
		...(json === undefined ? {} : { body: typeof json === "string" ? json : JSON.stringify(json) }),
	});

beforeAll(async () => {
	const auth = await createTestAuth();
	posterToken = await auth.sign({}, POSTER);
	otherToken = await auth.sign({}, OTHER);
	app = new OpenAPIHono();
	app.onError(errorHandler);
	app.route("/", createSignageWorkRoute(auth.middleware));
});

afterAll(async () => {
	for (const id of ids) await docOf(id).delete();
});

describe("POST /signage-works", () => {
	test("審査待ちで保存し、投稿した人はトークンから取る", async () => {
		const res = await post("/signage-works", posterToken, body);

		expect(res.status).toBe(201);
		const { id } = SignageWorkSubmitResponseSchema.parse(await res.json());
		ids.push(id);
		const work = SignageWorkSchema.parse((await docOf(id).get()).data());
		expect(work).toMatchObject({ status: "pending", templateId: "recruit", values, submittedBy: { uid: POSTER }, publishUntil: null });
		expect((await listPublishedSignageWorks()).map(w => w.id)).not.toContain(id);
	});

	test.each([
		["知らないテンプレート", { templateId: "unknown" }],
		["値の範囲の外", { values: { ...values, progress: 1.1 } }],
		["選択肢に無い文", { values: { ...values, message: "自由な文" } }],
		["値の不足", { values: { visible: true } }],
		["テンプレートに無い値", { values: { ...values, text: "自由な文" } }],
		["31字の題名", { title: "あ".repeat(31) }],
		["過去の終わりの日", { publishUntil: "2026-01-02" }],
		["古い許諾の版", { consentVersion: "old" }],
		["知らない項目", { submittedBy: { uid: OTHER } }],
	])("%sは400", async (_, override) => {
		const res = await post("/signage-works", posterToken, { ...body, ...override });

		expect(res.status).toBe(400);
		expect((await res.json()).status).toBe("error");
	});

	test("壊れたjsonは400", async () => {
		const res = await post("/signage-works", posterToken, "{");

		expect(res.status).toBe(400);
		expect((await res.json()).status).toBe("error");
	});

	test("大きすぎる本文は413、トークンが無ければ401", async () => {
		expect((await post("/signage-works", posterToken, { ...body, title: "a".repeat(20000) })).status).toBe(413);
		expect((await post("/signage-works", undefined, body)).status).toBe(401);
	});
});

describe("GET /signage-works/mine", () => {
	test("自分の作品だけを新しい順に返し、承認した人のメールアドレスは返さない", async () => {
		const auth = await createTestAuth();
		const uid = "google-oauth2|work-mine";
		const own = { uid, email: "mine@fun.ac.jp" };
		await seed("work-mine-old", { submittedBy: own, status: "rejected", reviewedBy: { uid: admin.uid, email: admin.email }, reviewNote: "題名が長いため" });
		await seed("work-mine-new", { submittedBy: own, createdAt: at("2026-02-01T00:00:00Z") });
		await seed("work-not-mine");

		const res = await new OpenAPIHono().route("/", createSignageWorkRoute(auth.middleware))
			.request("/signage-works/mine", { headers: { Authorization: `Bearer ${await auth.sign({}, uid)}` } });
		const text = await res.text();
		const { works } = MySignageWorksResponseSchema.parse(JSON.parse(text));

		expect(works.map(w => w.id)).toEqual(["work-mine-new", "work-mine-old"]);
		expect(works[1].reviewNote).toBe("題名が長いため");
		expect(text).not.toContain(admin.email);
	});

	test("トークンが無ければ401", async () => {
		expect((await app.request("/signage-works/mine")).status).toBe(401);
	});
});

describe("審査と取り下げ", () => {
	test("承認すると一覧に出て、取り下げると外れる", async () => {
		await seed("work-flow");
		await approveSignageWork("work-flow", admin);
		expect((await listPublishedSignageWorks()).map(w => w.id)).toContain("work-flow");

		const res = await post("/signage-works/work-flow/withdraw", posterToken);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: "work-flow", status: "revoked" });
		expect((await listPublishedSignageWorks()).map(w => w.id)).not.toContain("work-flow");
	});

	test("却下すると理由が残り、却下の後は承認できず、取り下げは409", async () => {
		await seed("work-reject");
		expect(await rejectSignageWork("work-reject", admin, "内容が分からないため")).toMatchObject({ status: "rejected", reviewNote: "内容が分からないため" });

		await expect(approveSignageWork("work-reject", admin)).rejects.toThrow(PostStatusConflictError);
		const res = await post("/signage-works/work-reject/withdraw", posterToken);
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ status: "error", message: "signageWork status is rejected" });
	});

	test("ほかの人の作品と無いidは404で、作品は変わらない。管理者は取り下げられる", async () => {
		await seed("work-others");

		expect((await post("/signage-works/work-others/withdraw", otherToken)).status).toBe(404);
		expect((await post("/signage-works/no-such-work/withdraw", posterToken)).status).toBe(404);
		expect((await docOf("work-others").get()).data()?.status).toBe("pending");
		expect((await revokeSignageWork("work-others", { user: admin, role: "admin" })).revokedBy?.role).toBe("admin");
	});

	test("トークンが無ければ401", async () => {
		expect((await post("/signage-works/work-others/withdraw")).status).toBe(401);
	});
});

describe("GET /signage/works", () => {
	test("掲載期間内の承認済みの作品だけを、古い順に返す。投稿した人は返さない", async () => {
		const approved = { status: "approved" };
		await seed("work-list-new", { ...approved, createdAt: at("2026-02-01T00:00:00Z") });
		await seed("work-list-old", approved);
		await seed("work-list-pending");
		await seed("work-list-ended", { ...approved, publishUntil: at("2026-01-02T00:00:00Z") });
		await seed("work-list-future", { ...approved, publishFrom: at("2999-01-01T00:00:00Z") });

		const res = await createApp("ingest").request("/signage/works");
		const text = await res.text();

		expect(res.status).toBe(200);
		const works = SignageWorksResponseSchema.parse(JSON.parse(text)).works.filter(w => w.id.startsWith("work-list-"));
		expect(works.map(w => w.id)).toEqual(["work-list-old", "work-list-new"]);
		expect(works[0]).toEqual({ id: "work-list-old", templateId: "recruit", title: "作品 work-list-old", values, publishUntil: null });
		expect(text).not.toContain("poster@fun.ac.jp");
	});

	test("値かテンプレートが合わないドキュメントは、ログに残して飛ばす", async () => {
		const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
		await seed("work-broken-values", { status: "approved", values: { visible: true } });
		await seed("work-broken-template", { status: "approved", templateId: "removed" });
		try {
			const listed = (await listPublishedSignageWorks()).map(w => w.id);
			expect(listed).not.toContain("work-broken-values");
			expect(listed).not.toContain("work-broken-template");
			expect(log).toHaveBeenCalledTimes(2);
		} finally {
			log.mockRestore();
			await docOf("work-broken-values").delete();
			await docOf("work-broken-template").delete();
		}
	});
});
