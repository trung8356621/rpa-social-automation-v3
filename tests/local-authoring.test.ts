import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/main/storage.js";

test("local catalog and linked Scripts persist independently of server Action Tags", () => {
  const directory = mkdtempSync(join(tmpdir(), "rpa-local-authoring-"));
  const file = join(directory, "creator.sqlite");
  const url = "http://127.0.0.1:4183/threads";
  const link = { siteKey: "threads", key: "collect_posts" };
  try {
    const store = new Store(file);
    assert.deepEqual(store.localCatalog(), { sites: [], actions: [] });
    const catalog = {
      sites: [{ key: "threads", name: "Threads", url, browserSessionId: "qa" }],
      actions: [{ ...link, name: "Collect posts", capability: "collection" as const }],
    };
    store.saveLocalCatalog(catalog);
    const flow = store.newFlow("Collect posts", 1, {
      localAction: link, startUrl: url, resultType: "collection", collectionType: link.key,
    });
    store.db.close();

    const reopened = new Store(file);
    try {
      assert.deepEqual(reopened.localCatalog(), catalog);
      assert.deepEqual(reopened.actionTags(), []);
      assert.deepEqual(reopened.flow()?.localAction, link);
      assert.equal(reopened.flow()?.id, flow.id);
      assert.equal(reopened.flow()?.startUrl, url);
      assert.equal(reopened.flow()?.collectionType, link.key);
    } finally {
      reopened.db.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
