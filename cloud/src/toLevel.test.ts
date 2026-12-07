import { MaxDeviceData } from "./schema/max_device";
import { toLevel } from "./services/congestion";

const withBaseline = (baseline: number) => ({ baseline }) as MaxDeviceData;

describe("toLevel", () => {
	//基準値の20%ごとに1段上がる。区切りちょうどの台数は、下の段に入る
	test.each([
		[0, 1], [1, 1], [20, 1],
		[21, 2], [40, 2],
		[41, 3], [60, 3],
		[61, 4], [80, 4],
		[81, 5], [100, 5],
	])("基準値が100のとき、%i台はlevel %i", (count, level) => {
		expect(toLevel(count, withBaseline(100))).toBe(level);
	});

	test("基準値を超えても5で止まる", () => {
		expect(toLevel(300, withBaseline(100))).toBe(5);
	});

	test("基準値が無いとnull", () => {
		expect(toLevel(10, null)).toBeNull();
	});

	test("基準値が下限の9でも、台数を1ずつ増やして全部の段階を通る", () => {
		const levels = Array.from({ length: 10 }, (_, count) => toLevel(count, withBaseline(9)));
		expect(new Set(levels)).toEqual(new Set([1, 2, 3, 4, 5]));
	});
});
