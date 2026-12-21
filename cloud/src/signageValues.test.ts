import { OpenAPIHono } from "@hono/zod-openapi";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { createApp } from "./app";
import { createSignageWorkRoute } from "./controllers/signage_work";
import { errorHandler } from "./middlewares/error_handler";
import { SignageStateResponseSchema } from "./schema/api/signage_work";
import { CONSENT_VERSION } from "./schema/pr_asset";
import { SignageValueChangeSchema } from "./schema/signage_values";
import { listPublishedSignageWorks } from "./services/signage_work";
import { createTestAuth } from "./testing/auth";

const POSTER = "google-oauth2|values-poster";
const initial = { visible: true, progress: 0.2, message: "needed" };
const changed = { visible: true, progress: 0.9, message: "almost" };

let app: OpenAPIHono;
let posterToken: string;
let otherToken: string;
const ids: string[] = [];

const db = getFirestore();
const docOf = (id: string) => db.collection("signageWorks").doc(id);
const stateRef = db.collection("status").doc("signage_values");
const historyOf = async (id: string) =>
	(await db.collection("signage_value_history").where("workId", "==", id).get()).docs;

const seed = async (id: string, status: string) => {
	ids.push(id);
	const at = Timestamp.fromDate(new Date("2026-01-01T00:00:00Z"));
	await docOf(id).set({
		id, status, templateId: "recruit", title: id, values: initial,
		publishFrom: at, publishUntil: null, createdAt: at,
		submittedBy: { uid: POSTER, email: "poster@fun.ac.jp" },
		consent: { version: CONSENT_VERSION, agreedAt: at },
	});
};

const change = (id: string, values: unknown, token?: string) =>
	app.request(`/signage-works/${id}/values`, {
		method: "POST",
		headers: { ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }), "Content-Type": "application/json" },
		body: JSON.stringify({ values }),
	});

const state = async () => {
	const res = await createApp("ingest").request("/signage/state");
	expect(res.status).toBe(200);
	return SignageStateResponseSchema.parse(await res.json()).works;
};

beforeAll(async () => {
	const auth = await createTestAuth();
	posterToken = await auth.sign({}, POSTER);
	otherToken = await auth.sign({}, "google-oauth2|values-other");
	app = new OpenAPIHono();
	app.onError(errorHandler);
	app.route("/", createSignageWorkRoute(auth.middleware));
});

beforeEach(() => stateRef.delete());

afterAll(async () => {
	for (const id of ids) {
		await docOf(id).delete();
		for (const doc of await historyOf(id)) await doc.ref.delete();
	}
	await stateRef.delete();
});

test("写しのドキュメントが無ければ、空の一覧を返す", async () => {
	expect(await state()).toEqual([]);
});

test("値を変えると、/signage/stateと一覧の両方に出て、履歴が残る", async () => {
	await seed("values-change", "approved");

	const res = await change("values-change", changed, posterToken);

	expect(res.status).toBe(200);
	expect(await res.json()).toEqual({ id: "values-change", values: changed });
	expect(await state()).toEqual([{ id: "values-change", values: changed, updatedAt: expect.any(String) }]);
	expect((await listPublishedSignageWorks()).find(w => w.id === "values-change")?.values).toEqual(changed);
	const history = await historyOf("values-change");
	expect(history).toHaveLength(1);
	expect(SignageValueChangeSchema.parse(history[0].data())).toMatchObject({
		templateId: "recruit", before: initial, after: changed, changedBy: { uid: POSTER },
	});
});

test("今と同じ値なら、履歴も写しも書かない", async () => {
	await seed("values-same", "approved");

	expect((await change("values-same", initial, posterToken)).status).toBe(200);

	expect(await historyOf("values-same")).toHaveLength(0);
	expect(await state()).toEqual([]);
});

test("2つの作品の値を同時に変えても、どちらも残る", async () => {
	await seed("values-both-1", "approved");
	await seed("values-both-2", "approved");

	const results = await Promise.all([change("values-both-1", changed, posterToken), change("values-both-2", changed, posterToken)]);

	expect(results.map(r => r.status)).toEqual([200, 200]);
	expect((await state()).map(w => w.id).sort()).toEqual(["values-both-1", "values-both-2"]);
});

test("前の形の値の項目は、写しに残らない", async () => {
	await seed("values-replace", "approved");
	await stateRef.set({ works: { "values-replace": { values: { old: 1 }, updatedAt: Timestamp.now() } } });

	await change("values-replace", changed, posterToken);

	expect((await state())[0].values).toEqual(changed);
});

test.each([
	["範囲の外", { ...initial, progress: -0.1 }],
	["一部だけ", { progress: 0.5 }],
	["テンプレートに無い項目", { ...initial, text: "自由な文" }],
	["入れ子の値", { ...initial, message: { a: 1 } }],
])("%sは400で、値は変わらない", async (_, values) => {
	await seed("values-invalid", "approved");

	expect((await change("values-invalid", values, posterToken)).status).toBe(400);
	expect((await docOf("values-invalid").get()).data()?.values).toEqual(initial);
});

test.each(["pending", "rejected", "revoked"])("%sの作品の値は変えられず409", async (status) => {
	await seed(`values-${status}`, status);

	const res = await change(`values-${status}`, changed, posterToken);

	expect(res.status).toBe(409);
	expect(await res.json()).toEqual({ status: "error", message: `signageWork status is ${status}` });
	expect(await state()).toEqual([]);
});

test("ほかの人の作品は、状態によらず404で、無いidも404。トークンが無ければ401", async () => {
	await seed("values-others", "approved");
	await seed("values-others-pending", "pending");

	expect((await change("values-others", changed, otherToken)).status).toBe(404);
	expect((await change("values-others-pending", changed, otherToken)).status).toBe(404);
	expect((await change("no-such-work", changed, posterToken)).status).toBe(404);
	expect((await change("values-others", changed)).status).toBe(401);
	expect((await docOf("values-others").get()).data()?.values).toEqual(initial);
});

test("取り下げると写しから消え、ほかの作品の値は残る", async () => {
	await seed("values-withdraw", "approved");
	await seed("values-keep", "approved");
	await change("values-withdraw", changed, posterToken);
	await change("values-keep", changed, posterToken);

	const res = await app.request("/signage-works/values-withdraw/withdraw", {
		method: "POST", headers: { Authorization: `Bearer ${posterToken}` },
	});

	expect(res.status).toBe(200);
	expect((await state()).map(w => w.id)).toEqual(["values-keep"]);
});

test("写しの1件が壊れていても、ほかの作品の値は返す", async () => {
	const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
	await stateRef.set({ works: { broken: { values: "x" }, fine: { values: changed, updatedAt: Timestamp.now() } } });
	try {
		expect((await state()).map(w => w.id)).toEqual(["fine"]);
		expect(log).toHaveBeenCalledTimes(1);
	} finally {
		log.mockRestore();
	}
});

test("値を一度も変えていない作品を取り下げても、写しの読み出しでエラーにならない", async () => {
	await seed("values-untouched", "approved");
	const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
	try {
		await app.request("/signage-works/values-untouched/withdraw", {
			method: "POST", headers: { Authorization: `Bearer ${posterToken}` },
		});
		expect(await state()).toEqual([]);
		expect(log).not.toHaveBeenCalled();
	} finally {
		log.mockRestore();
	}
});
