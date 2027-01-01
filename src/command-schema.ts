const userOption = (name: string, description: string) => ({ type: 6, name, description });
const pageOption = { type: 4, name: "page", description: "Page number", min_value: 1, max_value: 1000 };
const opponents = Array.from({ length: 4 }, (_, index) =>
  userOption(`opponent${index + 1}`, "Another player to include"));

export const COMMANDS = [
  { name: "ping", description: "Check whether ArugoBot is responding." },
  { name: "help", description: "See commands and examples." },
  {
    name: "register", description: "Link your Codeforces handle.",
    options: [{ type: 3, name: "handle", description: "Your Codeforces handle", required: true, max_length: 24 }],
  },
  { name: "unlink", description: "Unlink your handle and delete your Arugo rating and history on this server." },
  {
    name: "challenge", description: "Start a rated challenge on your own or with up to four friends.",
    options: [
      { type: 3, name: "problem", description: "Problem ID (1000A) or rating (1500)", required: true, max_length: 16 },
      {
        type: 4, name: "minutes", description: "Time limit", required: true,
        choices: [40, 60, 80, 100, 120].map((value) => ({ name: `${value} minutes`, value })),
      },
      ...opponents,
    ],
  },
  {
    name: "virtual-participation", description: "Choose a past Codeforces round you haven't tried.",
  },
  {
    name: "suggest", description: "Find problems no one in your group has solved.",
    options: [
      { type: 4, name: "rating", description: "Problem rating (a multiple of 100)", required: true, min_value: 800, max_value: 3500 },
      ...opponents,
    ],
  },
  {
    name: "rating", description: "See how your Arugo rating has changed.",
    options: [userOption("user", "View another player's rating")],
  },
  {
    name: "history", description: "See past results and rating changes.",
    options: [userOption("user", "View another player's results"), pageOption],
  },
  { name: "leaderboard", description: "See this server's rankings.", options: [pageOption] },
].map((command) => ({ ...command, type: 1, contexts: [0], integration_types: [0] }));
