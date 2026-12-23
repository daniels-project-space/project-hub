export const PRIVATE_LOCAL_APPS = {
  automation: {
    name: "YouTube Automation",
    description: "The private local automation workspace, separate from YouTube Studio AI and the earlier hosted app.",
    web: "127.0.0.1:39362",
    launchUrl: "http://127.0.0.1:39362/",
    database: "127.0.0.1:39320",
  },
  "studio-workshop": {
    name: "YouTube Studio AI",
    description: "The private local channel and pipeline design workshop, separate from YouTube Automation and the earlier hosted app.",
    web: "127.0.0.1:39462",
    launchUrl: "http://127.0.0.1:39462/",
    database: "127.0.0.1:39420",
  },
} as const;

export function privateLocalApp(key: string) {
  return Object.hasOwn(PRIVATE_LOCAL_APPS, key) ? PRIVATE_LOCAL_APPS[key as keyof typeof PRIVATE_LOCAL_APPS] : undefined;
}
