import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// Every Tollvex page is dynamic, so no incremental cache (R2) is configured.
export default defineCloudflareConfig({});
