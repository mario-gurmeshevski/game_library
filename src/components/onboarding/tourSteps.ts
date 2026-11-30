/**
 * Step definitions for the first-run onboarding tour.
 *
 * Each step pins to a route and optionally a `[data-tour]` target the spotlight highlights; `activate` entries are clicked
 * (best-effort, aria-guarded) before the step is shown so the manage/list tabs open exactly the way a user would reach them.
 * The route order here is the tour order: dashboard, games (filters + the four manage tabs), lists, links, settings.
**/
export const ONBOARDING_STORAGE_KEY = "game-library.onboarding.v1";
export const ONBOARDING_RESTART_EVENT = "game-library:onboarding-restart";

export interface TourActivate {
  selector: string;
  // When set, the click only fires while this aria attribute is not "true" - without the guard, re-running the attempt loop would toggle Manage (or a tab) straight back off.
  attr?: string;
}

export interface TourStep {
  route: string;
  // Selector of the element to spotlight; omitted = centered card without a spotlight.
  target?: string;
  activate?: TourActivate[];
  title: string;
  body: string;
}

const dataTour = (name: string) => `[data-tour="${name}"]`;

const MANAGE_BUTTON = dataTour("games-manage-button");
const manageTab = (id: string) => dataTour(`manage-tab-${id}`);
const listsTab = (key: string) => dataTour(`lists-tab-${key}`);
const settingsTab = (id: string) => dataTour(`settings-tab-${id}`);
const settingsCard = (id: string) => dataTour(`settings-card-${id}`);

export const TOUR_STEPS: TourStep[] = [
  {
    route: "/",
    title: "Welcome to Game Library",
    body: "This quick tour shows you around: browsing your collection, managing your library, and hooking up data providers. It takes about a minute - use Next to move along, or Skip onboarding anytime.",
  },
  {
    route: "/",
    target: dataTour("dashboard-stats"),
    title: "Your dashboard",
    body: "The stat tiles sum up your collection at a glance: games Collected, Wanted, queued To Delete, total Collection size, and how many consoles your Library holds.",
  },
  {
    route: "/",
    target: dataTour("dashboard-platforms"),
    title: "Platform progress",
    body: "Each row is a console with a progress bar of what you own out of its full datfile. Click a row to jump straight into that console's games.",
  },
  {
    route: "/games",
    target: dataTour("games-filters"),
    title: "Browsing games",
    body: "Search and filter by console, region, genre, status and more, then sort the results. Mark any game as Have, Want or Delete right from its row - that's how your collection grows.",
  },
  {
    route: "/games",
    target: MANAGE_BUTTON,
    title: "The Manage button",
    body: "Next to the filters sits Manage, the switch to the library tools. The next four steps walk through each of its tabs.",
  },
  {
    route: "/games",
    target: manageTab("consoles"),
    activate: [
      { selector: MANAGE_BUTTON, attr: "aria-pressed" },
      { selector: manageTab("consoles"), attr: "aria-selected" },
    ],
    title: "Manage · Consoles",
    body: "Every console is one datfile (.dat / .xml from Redump, No-Intro, TOSEC, FinalBurn Neo or MAME) you import here - datfiles define which games exist in your library. Removing a console also deletes its games and your have/want marks.",
  },
  {
    route: "/games",
    target: manageTab("pc"),
    activate: [
      { selector: MANAGE_BUTTON, attr: "aria-pressed" },
      { selector: manageTab("pc"), attr: "aria-selected" },
    ],
    title: "Manage · PC games",
    body: "PC games aren't in datfiles, so you add them here by title - pick a store and a status - or paste a whole list at once with Bulk add.",
  },
  {
    route: "/games",
    target: manageTab("bulk"),
    activate: [
      { selector: MANAGE_BUTTON, attr: "aria-pressed" },
      { selector: manageTab("bulk"), attr: "aria-selected" },
    ],
    title: "Manage · Mark from list",
    body: "Paste a list of titles, choose a status, and the app finds matches across your consoles and marks them in bulk. Ambiguous names open a picker so you confirm each one.",
  },
  {
    route: "/games",
    target: manageTab("genres"),
    activate: [
      { selector: MANAGE_BUTTON, attr: "aria-pressed" },
      { selector: manageTab("genres"), attr: "aria-selected" },
    ],
    title: "Manage · Game data",
    body: "Fill in genres, player counts, release dates and descriptions by fetching from IGDB, ScreenScraper and RAWG. The providers themselves are configured in Settings.",
  },
  {
    route: "/lists",
    target: listsTab("have"),
    activate: [{ selector: listsTab("have") }],
    title: "Lists · Owned",
    body: "Everything you've marked Have, grouped by console - the same marks you make in the Games browser, now as tidy per-platform lists.",
  },
  {
    route: "/lists",
    target: listsTab("want"),
    activate: [{ selector: listsTab("want") }],
    title: "Lists · Wanted",
    body: "Your wishlist: every game marked Want, ready to hunt down next.",
  },
  {
    route: "/lists",
    target: listsTab("delete"),
    activate: [{ selector: listsTab("delete") }],
    title: "Lists · To Delete",
    body: "The deletion queue. Games marked Delete stay in your library until you actually remove them, and this tab shows how much space they'd free.",
  },
  {
    route: "/links",
    target: dataTour("links-form"),
    title: "Save useful links",
    body: "Keep your go-to sites one tap away. Add a title, URL and category - Emulator, ROM or DAT Files - plus an optional description.",
  },
  {
    route: "/links",
    target: dataTour("links-list"),
    title: "Your resources",
    body: "Saved links are grouped by category so emulator sites, ROM sources and datfile archives stay organized. Every entry can be edited or deleted later.",
  },
  {
    route: "/settings",
    target: settingsCard("igdb"),
    activate: [{ selector: settingsTab("accounts"), attr: "aria-selected" }],
    title: "Settings · Accounts",
    body: "The Accounts tab holds the game-data providers. The primary source is IGDB - create a free app at dev.twitch.tv/console and paste the client ID and secret here.",
  },
  {
    route: "/settings",
    target: settingsCard("screenscraper"),
    activate: [{ selector: settingsTab("accounts"), attr: "aria-selected" }],
    title: "Settings · ScreenScraper",
    body: "Fallback for titles IGDB misses - especially Japanese and pre-2000 releases. Needs a free account plus developer credentials from the site.",
  },
  {
    route: "/settings",
    target: settingsCard("rawg"),
    activate: [{ selector: settingsTab("accounts"), attr: "aria-selected" }],
    title: "Settings · RAWG",
    body: "A third source for stubborn titles. Grab a free API key at rawg.io/apidocs - the free plan covers roughly 20,000 requests a month.",
  },
  {
    route: "/settings",
    target: settingsCard("ai"),
    activate: [{ selector: settingsTab("accounts"), attr: "aria-selected" }],
    title: "Settings · AI Assistant",
    body: "Powers the chat circle in the corner, which recommends games from your library. Any OpenAI-compatible endpoint works - Ollama or LM Studio locally, or a hosted API - and the switch turns it off entirely.",
  },
  {
    route: "/settings",
    target: settingsCard("translation"),
    activate: [{ selector: settingsTab("translation"), attr: "aria-selected" }],
    title: "Settings · Title translation",
    body: "The Translation tab downloads small language models that run on this machine - no external service, no rate limits. Grab the languages your dats contain (French, German, Russian and Spanish cover most libraries), then flip the switch: localized titles match their English names.",
  },
  {
    route: "/settings",
    target: dataTour("settings-actions"),
    title: "Saving & testing",
    body: "Everything saves itself a moment after you stop typing - values are stored in the database and used immediately, no restart. Test connection checks each provider and reports exactly what works.",
  },
  {
    route: "/settings",
    title: "You're all set",
    body: "Import a datfile, mark some games, and the dashboard comes alive. If you ever want this tour again, there's a Replay onboarding button in Settings. Enjoy your library!",
  },
];
