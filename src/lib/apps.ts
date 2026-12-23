// Known apps catalog. Single source of truth — populated as apps migrate to
// Vercel / are wired up. Status drives visual treatment in the dock.

export type AppStatus = "live" | "wip" | "idea";

export type AppEntry = {
  slug: string;
  name: string;
  short: string; // 1-2 letter monogram
  description: string;
  status: AppStatus;
  vercelUrl?: string;
  /** An interactive concept preview hosted within Project Hub. */
  previewUrl?: string;
  /** Hub-hosted access information, not a launch URL for the application. */
  accessInfoUrl?: string;
  /** Defaults to a new tab. Use the current tab for app-style workspaces. */
  openInNewTab?: boolean;
  githubUrl?: string;
  category: "platform" | "creator" | "ops" | "ai" | "experiment";
  /** Pinned to the start of the top app carousel. */
  featured?: boolean;
};

export const APPS: AppEntry[] = [
  // Live / deployed
  {
    slug: "hyper-render-service",
    name: "Hyper Render Service",
    short: "HR",
    description: "Hyper render queue, project priorities and live GPU usage.",
    status: "live",
    vercelUrl: "https://hyper-render-service.vercel.app/",
    githubUrl: "https://github.com/daniels-project-space/hyper-render-service",
    category: "platform",
    featured: true,
  },
  {
    slug: "remote-work-hub",
    name: "Remote Work Hub",
    short: "RW",
    description: "Cloud Claude Code agents per project.",
    status: "live",
    vercelUrl: "https://remote-work-hub-sepia.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/remote-work-hub",
    category: "platform",
  },
  {
    slug: "project-hub",
    name: "Project Hub",
    short: "PH",
    description: "This dashboard. Umbrella for all apps.",
    status: "live",
    vercelUrl: "https://project-hub-olive-pi.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/project-hub",
    category: "platform",
  },
  {
    slug: "render-engine",
    name: "Render Engine",
    short: "RE",
    description: "Shared rendering dashboard with project-owned R2 outputs. Final GPU lanes are in qualification.",
    status: "wip",
    vercelUrl: "https://render-engine-sable.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/render-engine",
    category: "platform",
  },
  {
    slug: "verified-stays",
    name: "Vera Stay",
    short: "VS",
    description: "Visual-first verified-stay marketplace concept MVP — open the interactive preview from this dashboard.",
    status: "wip",
    previewUrl: "/vera-stay",
    openInNewTab: false,
    featured: true,
    githubUrl: "https://github.com/daniels-project-space/verified-stays",
    category: "experiment",
  },

  {
    slug: "rental-manager-v2",
    name: "Rental Manager",
    short: "RM",
    description: "Hygglo rental ops dashboard — DB Cinema + Leo Adams.",
    status: "live",
    vercelUrl: "https://rental-manager-v2-nu.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/rental-manager-v2",
    category: "ops",
  },
  {
    slug: "db-cinema-v2",
    name: "Db Cinema Rentals",
    short: "DB",
    description: "Standalone film-gear rental storefront. Browse, book, pay.",
    status: "live",
    vercelUrl: "https://db-cinema-v2.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/db-cinema-v2",
    category: "ops",
  },
  {
    slug: "jarvis",
    name: "JARVIS",
    short: "JV",
    description: "Personal ops assistant — voice, memory, background agents.",
    status: "live",
    vercelUrl: "https://jarvis-orcin-six.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/jarvis",
    category: "ai",
  },
  {
    slug: "app-factory",
    name: "App Factory",
    short: "AF",
    description: "Autonomous React Native pipeline.",
    status: "wip",
    category: "platform",
  },
  {
    slug: "autostudio",
    name: "AutoStudio",
    short: "AS",
    description: "Video pipeline.",
    status: "wip",
    category: "creator",
  },
  {
    slug: "travel-film-editor",
    name: "Travel Film Editor",
    short: "TF",
    description: "AI-assisted travel-film assembly and review.",
    status: "live",
    vercelUrl: "https://travel-film-editor.vercel.app",
    openInNewTab: false,
    githubUrl: "https://github.com/daniels-project-space/travel-film-editor",
    category: "creator",
  },
  {
    slug: "aria",
    name: "ARIA",
    short: "Aⓡ",
    description: "Personal assistant + finance ledger.",
    status: "wip",
    category: "ai",
  },
  {
    slug: "lofi-generator",
    name: "Lofi Pipeline",
    short: "LF",
    description: "Locked music YouTube pipeline.",
    status: "wip",
    category: "creator",
  },
  {
    slug: "ai-instagram",
    name: "AI Instagram",
    short: "IG",
    description: "Instagram automation.",
    status: "wip",
    category: "creator",
  },
  {
    slug: "caption-ai",
    name: "CaptionAI",
    short: "CA",
    description: "Caption generation.",
    status: "wip",
    category: "ai",
  },
  {
    slug: "marketing-agent",
    name: "Marketing Agent",
    short: "MA",
    description: "Outreach + content workflows.",
    status: "wip",
    category: "ops",
  },
  {
    slug: "finance-engine-v2",
    name: "Finance Engine v2",
    short: "FE",
    description: "Self-improving crypto strategy lab — gauntlet-validated, paper-incubated champions.",
    status: "live",
    vercelUrl: "https://finance-engine-v2-cyan.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/finance-engine-v2",
    category: "ops",
  },
  {
    slug: "equity-radar",
    name: "Equity Radar",
    short: "ER",
    description:
      "US equity watchlist — SEC-sourced fundamentals, daily asymmetry scoring, buy zones on the chart.",
    status: "live",
    vercelUrl: "https://equity-radar-danielmabro-news-projects.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/equity-radar",
    category: "ops",
  },
  {
    slug: "music-house",
    name: "Music House",
    short: "MH",
    description: "AI music label. Suno + Mureka generation, catalog, lyrics.",
    status: "live",
    vercelUrl: "https://music-house-nine.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/music-house",
    category: "creator",
  },
  {
    slug: "lito-music",
    name: "Lito Music",
    short: "LM",
    description: "Private Music3 studio — account, workspace library, playlists, and guided prompting.",
    status: "live",
    vercelUrl: "https://lito-music.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/lito-music",
    category: "creator",
  },
  {
    slug: "youtube-studio-ai",
    name: "YouTube Studio AI (hosted legacy)",
    short: "YS",
    description: "Earlier hosted YouTube Studio, separate from the private Studio AI workshop and Automation workspaces.",
    status: "live",
    vercelUrl: "https://youtube-studio-ai.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/youtube-studio-ai",
    category: "creator",
  },
  {
    slug: "youtube-automation-private",
    name: "YouTube Automation (private)",
    short: "YA",
    description: "Private local automation workspace. Remote access is not yet verified.",
    status: "wip",
    accessInfoUrl: "/private-local-apps/automation",
    openInNewTab: false,
    category: "creator",
  },
  {
    slug: "youtube-studio-workshop-private",
    name: "YouTube Studio AI (private)",
    short: "SW",
    description: "Private local channel and pipeline design workshop. Remote access is not yet verified.",
    status: "wip",
    accessInfoUrl: "/private-local-apps/studio-workshop",
    openInNewTab: false,
    category: "creator",
  },
  {
    slug: "clicklift",
    name: "Clicklift",
    short: "CL",
    description: "Standalone AI thumbnail studio — source-aware concepts, 2K candidates, mobile-quality QA, private gallery, and subscription credits.",
    status: "live",
    vercelUrl: "https://clicklift-bice.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/clicklift",
    category: "creator",
    featured: true,
  },
  {
    slug: "the-council",
    name: "The Council",
    short: "TC",
    description: "Multi-LLM panel review.",
    status: "wip",
    category: "ai",
  },
  {
    slug: "storyforge",
    name: "StoryForge",
    short: "SF",
    description: "Long-form story workflow.",
    status: "wip",
    category: "creator",
  },
  {
    slug: "db-cinema",
    name: "DB Cinema",
    short: "DB",
    description: "Cinema-grade rental DB.",
    status: "wip",
    category: "ops",
  },

  {
    slug: "dropship-ai",
    name: "Dropship AI",
    short: "DS",
    description: "Autonomous AI dropshipping control plane — multi-tenant Shopify+CJ stores, organic-first content engine, human-gated approval queue.",
    status: "live",
    vercelUrl: "https://dropship-ai-cyan.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/dropship-ai",
    category: "ops",
  },

  {
    slug: "media-engine",
    name: "Media Engine",
    short: "ME",
    description: "Private marketing workspace — projects, channels, content, campaigns and measured results.",
    status: "live",
    vercelUrl: "/media-engine",
    githubUrl: "https://github.com/daniels-project-space/media-engine",
    category: "creator",
  },

  {
    slug: "app-factory-v2",
    name: "App Factory v2",
    short: "AF",
    description: "Autonomous idea→app builder — Mastra agents on Claude Max, Convex state machine, Trigger pipeline, Playwright+vision validation, forge lane for OSS conversions.",
    status: "live",
    vercelUrl: "https://app-factory-v2.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/app-factory-v2",
    category: "experiment",
  },
  {
    slug: "book-forge",
    name: "Book Forge",
    short: "BF",
    description: "AI publishing studio for original Kindle books, formatted review packets, and gated audiobook exports.",
    status: "wip",
    vercelUrl: "https://book-forge-six.vercel.app",
    githubUrl: "https://github.com/daniels-project-space/book-forge",
    category: "creator",
  },
];

export const APP_BY_SLUG: Record<string, AppEntry> = Object.fromEntries(
  APPS.map((a) => [a.slug, a]),
);
