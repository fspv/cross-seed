import xml2js from "xml2js";
import { describe, expect, it, vi } from "vitest";
import { UNKNOWN_TRACKER } from "../src/constants.js";
import { parseTorznabResults } from "../src/torznab.js";

const logs = vi.hoisted(() => ({
	verbose: vi.fn(),
	error: vi.fn(),
	debug: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
}));

vi.mock("../src/logger.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/logger.js")>()),
	logger: logs,
}));

async function parse(items: string) {
	const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:torznab="http://torznab.com/schemas/2015/feed" xmlns:torrent="http://xmlns.ezrss.it/0.1/">
 <channel><title>mock</title>${items}</channel>
</rss>`;
	return parseTorznabResults(await xml2js.parseStringPromise(xml), 7);
}

describe("parseTorznabResults", () => {
	it("parses a standard Prowlarr item", async () => {
		const [candidate] = await parse(`
  <item>
   <title>Some.Movie.2024.1080p</title>
   <guid>https://tracker/details/1</guid>
   <prowlarrindexer id="3" type="private">  Tracker  </prowlarrindexer>
   <link>https://prowlarr/dl/1</link>
   <size>1234</size>
   <pubDate>Sat, 12 Dec 2026 23:37:06 +0200</pubDate>
  </item>`);
		expect(candidate).toEqual({
			guid: "https://tracker/details/1",
			name: "Some.Movie.2024.1080p",
			tracker: "Tracker",
			link: "https://prowlarr/dl/1",
			size: 1234,
			pubDate: Date.parse("2026-12-12T21:37:06Z"),
			indexerId: 7,
		});
	});

	it("reads a guid that has attributes as a string", async () => {
		const [candidate] = await parse(`
  <item>
   <title>movie</title>
   <link>http://localhost/browse/597117/download.torrent</link>
   <guid isPermaLink="true">http://localhost/browse/597117</guid>
   <size>13569557531</size>
   <pubDate>Sat, 12 Dec 2026 23:37:06 +0200</pubDate>
  </item>`);
		expect(candidate.guid).toBe("http://localhost/browse/597117");
		expect(candidate.size).toBe(13569557531);
		expect(candidate.tracker).toBe(UNKNOWN_TRACKER);
	});

	it("falls back to enclosure and ezrss fields when size is absent", async () => {
		const [candidate] = await parse(`
  <item>
   <title>Example.Show.2024.1080p.WEBRip.x264-Group</title>
   <link>http://localhost/t/12345.torrent</link>
   <enclosure url="http://localhost/t/12345.torrent" length="1056410670" type="application/x-bittorrent"/>
   <guid isPermaLink="true">http://localhost/browse/12345</guid>
   <comments>http://localhost/browse/12345</comments>
   <category>Cartoons</category>
   <pubDate>Sun, 13 Dec 2026 01:35:06 +0200</pubDate>
   <torrent:contentLength>1056410670</torrent:contentLength>
   <torrent:infoHash>c4a5a1bd1adbf497fcd48d0f5695571006053e4d</torrent:infoHash>
  </item>`);
		expect(candidate).toMatchObject({
			guid: "http://localhost/browse/12345",
			link: "http://localhost/t/12345.torrent",
			size: 1056410670,
		});
	});

	it("uses torznab:attr size, torrent:contentLength and enclosure url", async () => {
		const candidates = await parse(`
  <item>
   <title>a</title><guid>a</guid><link>l</link>
   <torznab:attr name="seeders" value="3"/>
   <torznab:attr name="size" value="42"/>
  </item>
  <item>
   <title>b</title>
   <enclosure url="http://e/b.torrent" type="application/x-bittorrent"/>
   <torrent:contentLength>99</torrent:contentLength>
  </item>`);
		expect(candidates.map((c) => [c.guid, c.link, c.size])).toEqual([
			["a", "l", 42],
			["http://e/b.torrent", "http://e/b.torrent", 99],
		]);
		expect(candidates[1].pubDate).toBeUndefined();
	});

	it("skips unusable items instead of dropping the page", async () => {
		const candidates = await parse(`
  <item><guid>no-title</guid><link>l</link></item>
  <item><title>no-link</title><guid>g</guid></item>
  <item><title>ok</title><guid>g</guid><link>l</link><size>junk</size></item>`);
		expect(candidates).toHaveLength(1);
		expect(candidates[0].name).toBe("ok");
		expect(candidates[0].size).toBeUndefined();
		expect(logs.verbose).toHaveBeenCalledTimes(2);
	});

	it("returns nothing for an empty channel", async () => {
		expect(await parse("")).toEqual([]);
	});
});
