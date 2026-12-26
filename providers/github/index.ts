import { Provider } from "suco";
import { PublishGithubPagesLive } from "./src/publish-github-pages/live.ts";

export * from "./src/publish-github-pages/contract.ts";
export { PublishGithubPagesLive };

/** Abilities for GitHub, with its command `gh`. */
export const provider = Provider("github", {
  abilities: [PublishGithubPagesLive],
});
