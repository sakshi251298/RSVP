import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /**
   * Left to Node's own resolver instead of being bundled.
   *
   * Both reach for Node built-ins — `pg` for sockets, `redis` for sockets and
   * `node:diagnostics_channel` — and the bundler cannot provide those. `redis`
   * sits behind a dynamic `import()` in `lib/rate-limit-redis` precisely so it
   * is loaded only when `RATE_LIMIT_STORE=redis`, but webpack follows dynamic
   * imports when deciding what to bundle, so the exclusion has to be declared
   * here as well or the build fails on a package the app may never load.
   */
  serverExternalPackages: ["pg", "redis"],
};

export default nextConfig;
