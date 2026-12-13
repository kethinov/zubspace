// Imported first by the lane harness, before the Firefox helpers read their
// environment. Like scripts/nix-shell-or-host, prefer this checkout's
// git-ignored local/bin/geckodriver when GECKODRIVER_BIN is unset: the
// geckodriver on PATH may be a snap build that cannot drive a deb Firefox.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const localGeckodriver = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../local/bin/geckodriver");
if (!process.env.GECKODRIVER_BIN && fs.existsSync(localGeckodriver)) {
  process.env.GECKODRIVER_BIN = localGeckodriver;
}
