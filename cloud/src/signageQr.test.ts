import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { createApp } from "./app";
import { getQrDestination } from "./lib/qr_destination";
import * as firestore from "./repositories/firestore";
import { CONSENT_VERSION } from "./schema/pr_asset";
import { SignageQrScanSchema } from "./schema/signage_qr_scan";

const URL_VALUE = "https://example.com/recruit";
const values = { visible: true, progress: 0.4, message: "needed" };
const app = createApp("app");
const db = getFirestore();
const ids: string[] = [];

const scansOf = async (id: string) => (await db.collection("signage_qr_scans").where("workId", "==", id).get()).docs;

const seed = async (id: string, extra: Record<string, unknown> = {}) => {
	ids.push(id);
	const at = Timestamp.fromDate(new Date("2026-01-01T00:00:00Z"));
	await db.collection("signageWorks").doc(id).set({
		id, status: "approved", templateId: "recruit", title: id, values,
		publishFrom: at, publishUntil: null, createdAt: at,
		submittedBy: { uid: "google-oauth2|qr", email: "poster@fun.ac.jp" },
		consent: { version: CONSENT_VERSION, agreedAt: at },
		...extra,
	});
};

describe("GET /qr/{id}", () => {
	const original = process.env.SIGNAGE_RECRUIT_URL;

	beforeEach(() => {
		process.env.SIGNAGE_RECRUIT_URL = URL_VALUE;
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	afterAll(async () => {
		if (original === undefined) {
			delete process.env.SIGNAGE_RECRUIT_URL;
		} else {
			process.env.SIGNAGE_RECRUIT_URL = original;
		}
		for (const id of ids) {
			await db.collection("signageWorks").doc(id).delete();
			for (const doc of await scansOf(id)) await doc.ref.delete();
		}
	});

	test("読まれるたびに、時刻と値を記録して、決まったページへ転送する", async () => {
		await seed("qr-open");

		const res = await app.request("/qr/qr-open", { headers: { "User-Agent": "test-phone" } });
		await app.request("/qr/qr-open");

		expect(res.status).toBe(302);
		expect(res.headers.get("location")).toBe(URL_VALUE);
		expect(res.headers.get("cache-control")).toBe("no-store");
		const scans = await scansOf("qr-open");
		expect(scans).toHaveLength(2);
		expect(SignageQrScanSchema.parse(scans[0].data())).toMatchObject({ templateId: "recruit", values });
		expect(Object.keys(scans[0].data()).sort()).toEqual(["scannedAt", "templateId", "values", "workId"]);
	});

	test("HEADは転送するが、記録しない", async () => {
		await seed("qr-head");

		expect((await app.request("/qr/qr-head", { method: "HEAD" })).status).toBe(302);
		expect(await scansOf("qr-head")).toHaveLength(0);
	});

	test("審査中、掲載の終わった作品、無いidは404で、記録しない", async () => {
		await seed("qr-pending", { status: "pending" });
		await seed("qr-ended", { publishUntil: Timestamp.fromDate(new Date("2026-01-02T00:00:00Z")) });

		for (const id of ["qr-pending", "qr-ended", "qr-none"]) {
			expect((await app.request(`/qr/${id}`)).status).toBe(404);
			expect(await scansOf(id)).toHaveLength(0);
		}
	});

	test("飛び先が未設定なら404で、記録しない", async () => {
		jest.spyOn(console, "error").mockImplementation(() => undefined);
		delete process.env.SIGNAGE_RECRUIT_URL;
		await seed("qr-unset");

		expect((await app.request("/qr/qr-unset")).status).toBe(404);
		expect(await scansOf("qr-unset")).toHaveLength(0);
	});

	test("記録に失敗しても、転送する", async () => {
		jest.spyOn(console, "error").mockImplementation(() => undefined);
		jest.spyOn(firestore, "saveSignageQrScan").mockRejectedValue(new Error("unavailable"));
		await seed("qr-fail");

		expect((await app.request("/qr/qr-fail")).status).toBe(302);
	});

	test("httpsでない飛び先は例外", () => {
		process.env.SIGNAGE_RECRUIT_URL = "javascript:alert(1)";
		expect(() => getQrDestination("recruit")).toThrow("SIGNAGE_RECRUIT_URL must be an https url");
	});
});
