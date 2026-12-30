import { withEnv } from "cloudflare:workers";
import { meteredD1 } from "./d1-meter.mjs";
import { getDb } from "../../db/index.ts";
import * as media from "../../app/api/agent/media/route.ts";
import { handleAgentAsset } from "../../app/lib/agent-media-assets.ts";
import { readBrowserSubjects, updateBrowserSubject } from "../../app/lib/browser-media-store.ts";
import { cleanupDeletedGalleryAssets } from "../../app/lib/gallery-images.ts";
import { executeContentTool } from "../../app/lib/mcp-content-tools.ts";
import { contentInvoker } from "../../app/lib/mcp-dispatch.ts";
import { backupCoverHashes } from "../../app/lib/backup-cover-hashes.ts";
import { exportSiteBackup } from "../../app/lib/site-backup-data.ts";

// Isolated fixture only. No production routes or remote bindings.
const worker = {
  async fetch(request, env) {
    const { pathname, origin } = new URL(request.url);
    const key = env.DEFAULT_USER_ID;
    if (pathname === "/seed") {
      await env.DB.batch((await request.json()).map(q => env.DB.prepare(q)));
      return Response.json({ ok: true });
    }
    const { DB, cost } = meteredD1(env.DB);
    const result = await withEnv({ ...env, DB }, async () => {
      if (pathname === "/api/agent/gallery") return (await handleAgentAsset(request, "visual")).json();
      if (pathname === "/api/agent/media") return (await media.GET(request)).json();
      if (pathname === "/library") return (await readBrowserSubjects(getDb(), key)).subjects;
      if (pathname === "/edit") {
        const body = await request.json();
        return updateBrowserSubject(getDb(), key, body.id, body);
      }
      if (pathname === "/search") {
        const context = { userKey: key, grantId: "local", scopes: ["content:read"] };
        return (await executeContentTool("search_media", await request.json(), context, contentInvoker(context, origin))).structuredContent;
      }
      if (pathname === "/cleanup") {
        await cleanupDeletedGalleryAssets(getDb(), key, await request.json());
        return true;
      }
      if (pathname === "/backup") return exportSiteBackup(DB, key);
      if (pathname === "/hashes") return backupCoverHashes(DB, key, await request.json());
      throw new Error("unknown fixture route");
    });
    return Response.json({ result, cost });
  },
};

export default worker;
