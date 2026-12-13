import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Candidate } from "../src/pipeline.js";

const TEST_ROOT = await mkdtemp(join(tmpdir(), "cross-seed-rss-tests-"));

type Env = {
	db: typeof import("../src/db.js").db;
	rssPager: typeof import("../src/torznab.js").rssPager;
	indexer: import("../src/indexers.js").Indexer;
};

async function createEnv(): Promise<Env> {
	process.env.CONFIG_DIR = await mkdtemp(join(TEST_ROOT, "config-"));
	vi.resetModules();
	const { db } = await import("../src/db.js");
	const { createAppDirHierarchy } = await import("../src/configuration.js");
	const { initializeLogger } = await import("../src/logger.js");
	const { rssPager } = await import("../src/torznab.js");
	createAppDirHierarchy();
	initializeLogger({ verbose: false });
	await db.migrate.latest();
	// Only the columns rssPager reads; the rest have defaults.
	const [{ id }] = await db
		.insert({ name: "mock", url: "http://feed.invalid/rss", apikey: "" })
		.into("indexer")
		.returning("id");
	const indexer = {
		id,
		name: "mock",
		url: "http://feed.invalid/rss",
		apikey: "",
		limits: { default: 2, max: 2 },
	} as Env["indexer"];
	return { db, rssPager, indexer };
}

function feed(items: { guid: string; hoursAgo: number }[]) {
	const now = Date.now();
	return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>mock</title>${items
		.map(
			({ guid, hoursAgo }) => `<item>
  <title>${guid}</title>
  <guid isPermaLink="true">${guid}</guid>
  <link>http://feed.invalid/${guid}.torrent</link>
  <enclosure url="http://feed.invalid/${guid}.torrent" length="1000" type="application/x-bittorrent"/>
  <pubDate>${new Date(now - hoursAgo * 3_600_000).toUTCString()}</pubDate>
</item>`,
		)
		.join("")}</channel></rss>`;
}

async function collect(env: Env): Promise<Candidate[]> {
	const candidates: Candidate[] = [];
	for await (const candidate of env.rssPager(env.indexer, 30 * 86_400_000)) {
		candidates.push(candidate);
	}
	return candidates;
}

describe.sequential("rssPager", () => {
	let env: Env;

	beforeEach(async () => {
		env = await createEnv();
	});

	afterEach(async () => {
		vi.unstubAllGlobals();
		await env.db.destroy();
	});

	it("stops when a feed ignores offset and repeats the same page", async () => {
		const fetchMock = vi.fn(() =>
			Promise.resolve(
				new Response(
					feed([
						{ guid: "a", hoursAgo: 1 },
						{ guid: "b", hoursAgo: 2 },
					]),
				),
			),
		);
		vi.stubGlobal("fetch", fetchMock);

		const candidates = await collect(env);

		expect(candidates.map((c) => c.guid)).toEqual(["a", "b"]);
		expect(candidates[0].size).toBe(1000);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(
			await env.db("rss").where({ indexer_id: env.indexer.id }).first(),
		).toMatchObject({ last_seen_guid: "a" });
	});

	it("keeps paging a feed that honours offset", async () => {
		const pages = [
			[
				{ guid: "a", hoursAgo: 1 },
				{ guid: "b", hoursAgo: 2 },
			],
			[
				{ guid: "c", hoursAgo: 3 },
				{ guid: "d", hoursAgo: 4 },
			],
			[],
		];
		vi.stubGlobal(
			"fetch",
			vi.fn((url: string) => {
				const offset = Number(new URL(url).searchParams.get("offset"));
				return Promise.resolve(new Response(feed(pages[offset / 2])));
			}),
		);

		const candidates = await collect(env);

		expect(candidates.map((c) => c.guid)).toEqual(["a", "b", "c", "d"]);
	});
});
