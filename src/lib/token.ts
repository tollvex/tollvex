/** The contract address on Robinhood Chain. The home page shows the token card once this is set. */
const ADDRESS: string = "";
/** The token's page on Pons, where it launched. Its button appears once this is set. */
const LAUNCH_URL: string = "";

// On a local server, TOKEN_PREVIEW_ADDRESS and TOKEN_PREVIEW_LAUNCH_URL show the card before launch.
const preview = (name: string) => (process.env.NODE_ENV === "development" ? (process.env[name] ?? "") : "");

export const TOKEN = {
  address: ADDRESS || preview("TOKEN_PREVIEW_ADDRESS"),
  launchUrl: LAUNCH_URL || preview("TOKEN_PREVIEW_LAUNCH_URL"),
};

export const tokenExplorerUrl = (address: string) => `https://robinhoodchain.blockscout.com/token/${address}`;
