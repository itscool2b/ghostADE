import type { Config } from "@react-router/dev/config";
export default {
  ssr: false,
  prerender: [
    "/",
    "/features",
    "/bots",
    "/compare",
    "/from/conductor",
    "/download",
    "/privacy",
    "/terms",
    "/changelog",
    "/remote",
    "/admin",
    "/plus",
    "/plus/done",
    "/third-party-notices",
    "/404",
  ],
} satisfies Config;
