import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// Prerendered pages are served by the edge Worker (edge/worker.ts) and never revalidate, so no incremental cache (R2) is configured.
export default defineCloudflareConfig({});
