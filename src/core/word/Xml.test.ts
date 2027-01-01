import { describe, expect, it } from "vitest";
import { parseXml } from "./Xml";

describe("Word XML numeric character references", () => {
	it.each(["&#x110000;", "&#1114112;", "&#xD800;", "&#0;", "&#xFFFF;", "&#x;", "&#-1;", "&#12"])(
		"refuses %s in both a comment ID and the comment itself", bad => {
			expect(() => parseXml('<w:comment w:id="1' + bad + '2"/>')).toThrow(/numeric character reference/);
			expect(() => parseXml("<w:t>one" + bad + "two</w:t>")).toThrow(/numeric character reference/);
		}
	);

	it("keeps valid references and decodes escaped examples only once", () => {
		expect(parseXml('<w:t w:id="&#49;&#x32;">&#x1F642;&#10;&amp;#0;</w:t>').children).toEqual([
			{ name: "w:t", attrs: { "w:id": "12" }, children: ["🙂\n&#0;"] }
		]);
	});
});
